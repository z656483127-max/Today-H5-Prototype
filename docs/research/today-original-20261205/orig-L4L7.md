# orig-L4L7 — TCK 卡片呈现层(L4) + 数据层(L7) 原文事实提取与实现偏差清单

> 材料：`D:/wcheat/extract/交付包/_交付包/01_规格文档/07_L4_TCK卡片呈现层.html`（569 行，全文读完）
> 材料：`D:/wcheat/extract/交付包/_交付包/01_规格文档/10_L7_数据层.html`（685 行，全文读完）
> 对照实现：`Today-H5-Prototype/public/card-v2-renderer.js`（2199 行）+ `Today-H5-Prototype/server/tomorrow/generate/schemaV2.js`（103 行）+ `agent编排/data/app.sqlite`
> 本文只提取事实与列偏差，未改任何代码。引用格式：`[L4§xx]`=`07_L4_TCK卡片呈现层.html 第 xx 节`，`[L7§xx]`=`10_L7_数据层.html 第 xx 节`；行号指 HTML 源文件行。

---

## 一、TCK 卡片的 7 文件格式（逐字）

**来源：[L4§01]**（L82-88 白名单 pre 块；L91-92 警告框；L97-106 职责表）

硬编码文件名白名单，逐字 7 个：

```
build.json
widget.css
format.json
integrity.json
manifest.json
widget.mjs
widget.properties.css
```

> [L4§01 警告框，L91-92]：「**7 个文件，不是 6 个。** 38 个实际包中只有 6 个——**`build.json` 是构建期产物，发布包里不带。**」

各文件职责（[L4§1.1] 表，逐字）：

| 文件 | 典型大小 | 职责 |
| --- | --- | --- |
| format.json | 21 B | **信封格式版本**。全 38 个都是 `{"tckbFormat": 2}` |
| manifest.json | 398–557 B | 卡片元数据：id / name / version / type / sizes / slots |
| widget.mjs | 7.6–18 KB | ESM 组件代码。含 React 组件 + manifest 定义 |
| widget.css | 4–14 KB | 卡片样式。**以 `:host` 开头——Shadow DOM 作用域** |
| widget.properties.css | 188–1263 B | 属性面板样式。`@property` 声明 Tailwind 变量 |
| integrity.json | 325 B（恒定） | 3 个文件的 SHA-384 校验和 |
| build.json | — | **构建期产物，发布时剥离**。任何包中均不存在 |

补充 [L4§02]（L109-124）：format.json 全 38 个值完全一致 `{ "tckbFormat": 2 }`；校验错误消息逐字：

```
format ${d} predates the Task #57 Shadow-DOM cutover and must be re-baked
format ${d} is newer than this host supports — upgrade the host
```

含义：①存在 "Task #57 Shadow-DOM cutover" 历史节点，format 1→2 即 Shadow DOM 改造，旧包必须重新烘焙（re-baked）——不向后兼容的破坏性升级；②宿主只认 format 2，**严格等值匹配，不是范围匹配**。

---

## 二、SHA-384 寻址机制

**来源：[L4§03]**（L132-159）

### 3.1 integrity.json 完整结构（逐字，L136-140）

```json
{
  "widget.mjs":              { "sha384": "-0abxRJDI4CIo6kyLvJsZpBxRFK7J2A01lwQiNZLQOsaDPSgZhusycm1v2FkgXQv" },
  "widget.css":              { "sha384": "EXNxBACfB7A-0YFWxs5XqHcMAWnltIlBGSJtHSsk2SbQflXWAzXUVtQZ0eScIF8e" },
  "widget.properties.css":   { "sha384": "CZ3PgKVu1a9BVjM8CdsWhy6D__1-mFGFbuDldcQYQubZV64FtQWkDkDrJXdIuyTx" }
}
```

**只校验 3 个文件**（widget.mjs / widget.css / widget.properties.css）。format.json 和 manifest.json 不校验（L142）。

### 3.2 算法（从代码还原，L146-153）

```
async function hash(bytes) {
  const buf = await crypto.subtle.digest("SHA-384", bytes);
  // Uint8Array → String.fromCharCode 分批(32768) → btoa
  return btoa(str)
    .replaceAll("+", "-")     // base64 → base64url
    .replaceAll("/", "_")
    .replace(/=+$/, "");      // 去掉 padding
}
```

### 3.3 内容寻址（L156-158 box ok）

> 「**包的目录名（或 URL 的 `[hash]` 段）就是 `widget.mjs` 的 SHA-384。**」
> 验证：第一个卡片目录名 `-0abxRJDI4CIo6kyLvJsZpBxRFK7J...` 与 integrity.json 里 widget.mjs 的 sha384 **完全一致**。
> 「内容一变，地址就变，旧地址永远指向旧内容——不可变缓存。」配合 L3 的 `/api/widgets/v1/[hash]/bundle.tckb` 路由，形成 CDN 友好结构。

[M1]（L466-474）：包地址 = widget.mjs 的 SHA-384（base64url）；代价：任何一点改动（包括一个空格）都会产生新地址，旧包永久占空间。A 级证据。
[M3]（L486-493）：缺「卡片内容正确性」校验——manifest.json 和 format.json 不校验，manifest 里 summary 可以随便改而不被察觉。

---

## 三、Shadow DOM 结构

**来源：[L4§08]**（L360-397）

### 8.1 直接证据（L364-371）：widget.css 第一行

```css
:host {
    --spacing: calc(0.25 * var(--tck-rem, 16px));
    --font-weight-medium: 500;
    --font-weight-semibold: 600;
    --font-weight-bold: 700;
    --radius-lg: calc(0.5 * var(--tck-rem, 16px));
    --radius-xl: calc(0.75 * var(--tck-rem, 16px));
}
```

`@:host` 是 Shadow DOM 独有的伪类，只在 Shadow Root 内部样式表里有效，指向宿主元素。与 §02 的 "Task #57 Shadow-DOM cutover" 两处独立证据指向同一结论（L373-376）。

### 8.2 三个环境适配钩子（L380-387）

| 钩子 | 出现次数 | 作用 |
| --- | --- | --- |
| tck-coarse | 291 | 粗指针适配（触屏/手指），如 `tck-coarse:text-[13px]` |
| tck-pointer | 291 | 精确指针适配（鼠标）。与 coarse 互斥 |
| tck-rem | 86 | 根字号变量，所有尺寸基于 `var(--tck-rem, 16px)` |

291 次成对出现 → 每处样式几乎都做了指针类型双适配。

### 8.3 widget.properties.css（L391-397）

```css
@property --tw-leading { syntax: "*"; inherits: false; }
@property --tw-font-weight { syntax: "*"; inherits: false; }
...
```

用 CSS `@property` 显式重新注册 Tailwind CSS 变量——**因为 Shadow DOM 内部不继承外部变量声明，必须重新注册**。

未确认（[L4§12] D 级）：runtime 如何挂载 Shadow Root（挂载代码未定位到）。

---

## 四、L7 数据层（逐字）

### 4.1 九个 IndexedDB 库名（[L7§01]，L80-95 逐字）

来源 `packages_1qg2j2nyun2vs._.js` 模块 410262：

```js
let c = "unlogined", d = {
  queryCache:              "today-query-cache",
  agentProfile:            "today-agent-profile",
  todayArtifacts:          "today-artifacts",
  todayFeedsQueryCacheV2:  "today-feeds-query-cache-v2",
  dayInProgress:           "today-day-in-progress",
  chat:                    "chat-v2",
  canonicalChat:           "canonical-chat",
  chatComposerAttachments: "chat-composer-attachments"
}
```

第 9 个来自 `_1gzmm9cysisc8._.js`：

```js
let p = "chat-v2-composer", q = a => a ? `${p}:${encodeURIComponent(a)}` : p;
```

用途表（[L7§01]，逐字）：

| 库名 | 用途 | 技术 |
| --- | --- | --- |
| canonical-chat | **聊天核心**——消息、段、待发、收藏、屏蔽 | Dexie · 8 版 |
| chat-v2 | 旧版聊天（与 canonical 并存） | pooled store |
| chat-v2-composer | 输入框附件暂存 | pooled store |
| chat-composer-attachments | 附件元数据（另一套） | pooled store |
| today-query-cache | TanStack Query 缓存持久化（store: `queries`） | idb-keyval |
| today-feeds-query-cache-v2 | 信息流查询缓存（v2） | pooled store |
| today-agent-profile | 助理人格档案 | pooled store |
| today-artifacts | 产物（文档/文件） | pooled store |
| today-day-in-progress | 今日进展事件 | pooled store |

三套聊天存储并存：chat-v2 / canonical-chat / chat-v2-composer（[L7§01 警告框]）。canonical-chat 是新架构，chat-v2 是旧版遗留（配 L5 的 `messageProtocolVersion: "canonical-v1"`）。

库名生成规则（[L7§2.1]，L120-137 逐字）：

```js
static getDatabaseName(baseName, userId) {
  let scope = this.storageNamespace;
  return f(
    null === scope ? baseName : `${baseName}:scope:${encodeURIComponent(scope)}`,
    void 0 === userId ? this.activeUserId : e(userId)
  );
}
function f(name, userId) { return `${name}:${encodeURIComponent(userId)}`; }
```

最终库名形如：`canonical-chat:unlogined` / `canonical-chat:user_abc123` / `canonical-chat:scope:tenant-x:user_abc123`。用户 ID 存储键 `h = "today:indexeddb-user-id"`（[L7§2.2]）。

### 4.2 canonical-chat 七张活表（[L7§03]，逐字）

类字段声明（[L7§3.1]，L200-214）：

```
canonicalMessages; conversationCacheMetadata; conversationState;
messageSegments; pendingOutbounds; threadSuppressions; favoriteItems;
```

第 8 版最终表结构（[L7§3.2] 表，主键/索引 Dexie 语法逐字）：

| 表 | 主键 / 索引 |
| --- | --- |
| canonicalMessages | `[scopeKey+conversationId+id]`, `[scopeKey+conversationId+segmentId+segmentOrder]`, `[scopeKey+conversationId+clientMessageId]`, `[scopeKey+state]` |
| conversationCacheMetadata | `[scopeKey+conversationId]` |
| conversationState | `[scopeKey+conversationId]` |
| messageSegments | `[scopeKey+conversationId+id]`, `[scopeKey+conversationId+updatedAt]` |
| pendingOutbounds | `[scopeKey+conversationId+clientMessageId]`, `[scopeKey+conversationId+state]`, `[scopeKey+conversationId+createdAt]` |
| threadSuppressions | `[scopeKey+conversationId+threadId]`, `[scopeKey+conversationId+createdAt]` |
| favoriteItems | `[scopeKey+conversationId+messageId]`, `[scopeKey+conversationId+favoritedAt]` |

### 4.3 八版演进史（[L7§3.3] 表，逐字）

| 版本 | 变化 | 说明 |
| --- | --- | --- |
| v1 | 5 表：canonicalMessages / conversationState / pendingOutbounds / threadSuppressions / favoriteItems | 初版。消息有 `&[scopeKey+conversationId+sequence]` **唯一索引** |
| v2 | **+messageSegments**（`[scopeKey+conversationId+kind]`） | 引入「段」概念 |
| v3 | **+taskSnapshots**（`[scopeKey+taskId]`） | 从 `canonicalMessages.taskInfo` 抽成独立表，升级脚本搬数据并校验「任务不换会话」 |
| v4 | **+conversationCacheMetadata** | 缓存元数据（用于 schema 版本校验） |
| v5 | **canonicalMessages 索引更换**：`&[...sequence]` + `[...threadId+sequence]` → `[...segmentId+segmentOrder]` | **最关键**：从「序号」模型改成「段+序」模型 |
| v6 | canonicalMessages **+[scopeKey+state]** | 按状态跨会话查（对应 L5 的 `[scopeKey+state]` 索引） |
| v7 | **taskSnapshots: null** | **删除表**——任务快照改由服务端管理 |
| v8 | messageSegments 去掉 `kind` 索引；conversationState `latestSegmentId` → `tailSegmentId` | 简化段模型，语义更准（尾巴而非最新） |

v5/v7 是两次架构级转向（[L7§3.3 警告框]）：v5 为「分段懒加载」；v7 任务状态权威源彻底移到服务端。
v3 升级脚本细节（[L7§3.4]）：同一 taskId 出现在不同 conversationId 下直接抛错 `Task ${h.taskId} changed its stable conver...` 中断升级。

### 4.4 本层矫正（[L7§09]）

- 矫正一：「canonical-chat 有 8 张表」不准确——实际 **7 张活表**，taskSnapshots 在 v3 加入、v7 已删除；8 是「版本号到了 v8」。
- 矫正二：「v1→v7 迁移」少了一版——实际 **v1→v8，共 8 个版本定义、7 次升级**。
- 矫正三：Recipe 只存会话内存是桌面的规则，云端（L6）有 `/var/lib/sandbox/durable/` 持久区。

### 4.5 镜像架构与容错（[L7§05/§06]，事实摘录）

- **服务端是唯一真相源，本地 IndexedDB 全部是「镜像」**（[L7§00 核心结论]、[L7§05]）。方法名：`mirror()`、`mirror_skipped`、`cache_invalidated`、`cacheAdmission`、`hydrationRevisions`——没有一处叫 "save" 或 "store"。
- 数据流：服务端（HTTP history page 分页 + WebSocket `chat.message_ready.v2`/`message_updated.v2`）→ 内存（conversations Map）→ `schedulePersistence()` 排队合并 → `mirror()` Dexie transaction 写 IndexedDB。
- 缓存失效：每会话带 `cacheSchemaVersion`，版本不匹配 → `invalidateConversationCache` 整会话作废重拉（[L7§5.3]）。
- 内存保留五参数（[L7§04]，默认值逐字）：maxMessagesPerSegment=**500**、hardMaxMessagesPerSegment=**1000**（超则 `resident_window_overflow_preserved` 警告并拆段）、maxInactiveSegments=**4**、maxTerminalOutbounds=**50**、maxSuppressions=**256**。tail 段和 active 段永不驱逐（[L7§4.2]）。
- 三级容错（[L7§06]）：①任何 IndexedDB 报错 → `disablePersistence` 降级纯内存不重试；②单操作 1000ms 超时返回 fallback（`b = 1e3`），超时后 `markShortCircuited(dbName)`；③慢操作 5s/10s 两个检查点埋点（记录页面可见性/冻结状态），一次提交 19 个指标分解（含 `clock_drift_ms`）。
- 切换用户清理链（[L7§2.3/2.4]）：对 8 个 baseNames × 旧 userId 逐个 deleteDatabase；blocked 重试退避 `[500, 2000, 8000]` ms（共 10.5 秒），重试前查 `isActiveUserId` 防竞态。
- TCK 卡片缓存键 6 维度（[L7§7.2]，逐字）：`clientCardRevision: ({ batchId, cardId, cardType, dataRevision, schemaVersion, userId }) => [...b.clientCardData(), userId, batchId, cardId, cardType, schemaVersion, dataRevision]`——任一变化缓存键即变，「这和 L4 发现的 SHA-384 内容寻址是同一套思路」。

---

## 五、卡片生命周期

两份原文**没有独立命名「生命周期」的章节**；以下每一步均标注证据出处，按证据拼接（不臆测）：

1. **服务端生成** widget.mjs 成品——生成过程在 api.todayai.cn 后面，不可见（[L4§12] D 级「服务端如何生成 widget.mjs」；[L4§00 不做什么]）。
2. **打包**为 .tckb（ZIP，7 文件白名单）；build.json 构建期剥离（[L4§01]）。
3. **内容寻址命名**：地址 = widget.mjs 的 SHA-384（base64url），路由 `/api/widgets/v1/[hash]/bundle.tckb`（[L4§03.3]；[L4§11 M1]）。
4. **信封校验**：format.json 严格等值 `tckbFormat===2`，否则报 "must be re-baked" / "upgrade the host"（[L4§02]）。
5. **完整性校验**：integrity.json 只校验 3 个文件（widget.mjs/css/properties.css）的 SHA-384（[L4§03.1]）。
6. **Shadow DOM 挂载**（:host 实证；挂载代码未定位，[L4§12] D 级）→ 渲染 React 组件（[L4§08]）。
7. **交互**：slots.actions 全部 `chat.composer.fill`，点击把带完整上下文的提示词预填进输入框；**卡片不做任何写操作**（[L4§07]、[L4§11 M4-它]：6 个 v3 卡片全部审查，无一例外）。
8. **缓存失效**：客户端按 6 维度缓存键（userId+batchId+cardId+cardType+schemaVersion+dataRevision）精确失效（[L7§7.2]）。
9. **历史节点**：format 1→2 = "Task #57 Shadow-DOM cutover"，旧包必须 re-baked（[L4§02]）。

---

## 六、我们的实现（对照侧事实）

- **schemaV2 五层**（`Today-H5-Prototype/server/tomorrow/generate/schemaV2.js`；五层名来自 `docs/plan/ARCHITECTURE-MAP-20261205.md` L145「卡片 JSON schemaV2（五层：块/容器/样式/动作/槽位）」）：
  - 信封：`object==='card' && schemaVersion===2 && manifestVersion===3 && type==='feed'`，`engines.abi==='json-card/v2'`（schemaV2.js L45-46）。
  - `CARD_KINDS` 8 种：weather/brief/news/market/health/task/memory/insight（L2）。
  - sizes 允许 `fill-auto/1x1/2x1`（L47）；动作三选一 `chat.composer.fill`/`web.open`/`connector.navigate`，variant `primary|secondary`，color `sky|red`（L34）。
  - 预算：深度≤8、节点≤256、JSON≤256KB、动作≤20、chart 点≤1000；纯声明校验，无执行、无 HTML/SVG/CSS 编译（L1、L16、L41-94）。
- **card-v2-renderer.js**（`public/`，2199 行）：IIFE 全局自研 DOM 渲染器；常量与 schemaV2 对齐（MAX_DEPTH=8、MAX_NODES=256、MAX_JSON_BYTES=256KB、MAX_ACTIONS=20、MAX_CHART_POINTS=1000、CHART_KINDS 9 种含 dots，L9-30）。**无 Shadow DOM**：grep 无 `attachShadow`/`shadowRoot`；样式通过注入全局 `<style id="card-v2-style">` 到 `document.head`（L116-118、L308），以 `.card-v2` 类前缀 + CSS 变量隔离。无 React、无外部依赖（import react/@todayai-labs/tck 不存在）。
- **app.sqlite**（`agent编排/data/app.sqlite`）：服务端 SQLite 单库。实测当前文件仅含 `schema_migrations` 表且 **0 行**（`PRAGMA integrity_check=ok`）；启动时由 `server/store/sqlite.js` 应用 `server/data/migrations/001_init.sql`–`043_*` 共 40+ 迁移建表（batches/widgets/briefs/feedbacks/events/tasks/diaries/memories/preferences/…，均 CREATE TABLE，服务端关系表）。无 IndexedDB、无 Dexie、无 canonical-chat 7 表、无 userId 后缀库名隔离。
- 卡片下发：`server/tomorrow/presentation/feed.js` `presentCardContract()` 在 feed/batches 响应内联返回 JSON 卡片（经 `dialects.js` `card/v2 → validateCardV2`），**无 bundle.tckb 下载路由、无卡片内容寻址**。

---

## 七、偏差清单（原版 vs 我们）

| # | 维度 | 原版事实（出处） | 我们实现 | 判定 |
| --- | --- | --- | --- | --- |
| D1 | 卡片载体 | .tckb ZIP 7 文件包：widget.mjs(React ESM)+widget.css+widget.properties.css+manifest.json+integrity.json+format.json(+build.json 剥离) [L4§01] | 纯 JSON 信封卡片（object:"card"）+ 自研 DOM 渲染；无上述任何文件 | **结构性偏差**：包格式 vs 裸 JSON |
| D2 | 版本门 | format.json `tckbFormat===2` 严格等值，format 1 必须 re-baked [L4§02] | 无信封版本文件；以 `schemaVersion===2 && manifestVersion===3 && engines.abi==='json-card/v2'` 三元组校验（schemaV2.js L45-46） | 数值/语义不同：原版 manifestVersion 2|3、schemaVersion 1、abi v1；我们 manifestVersion=3 恒等、abi 字符串不同 |
| D3 | SHA-384 寻址 | 卡片地址 = widget.mjs SHA-384(base64url)，路由 /api/widgets/v1/[hash]/bundle.tckb [L4§03.3] | 有 SHA-384 内容寻址但**只用于四格式文档产物**（generateArtifact，ARCHITECTURE-MAP 板块⑤ L143）；卡片无内容寻址、无 bundle 路由 | **错位**：寻址能力有，用错了对象 |
| D4 | 完整性校验 | integrity.json 只校验 3 个文件；manifest/format 不校验（M3：summary 可被篡改）[L4§03.1/§11] | validateCardV2 全量深度校验 JSON（256KB/深度24/节点20000/白名单逐键） | 方向相反：原版校验包内文件摘要，我们校验卡片 JSON 本身 |
| D5 | Shadow DOM | :host 首行实证 + @property 重注册 Tailwind 变量 + tck-coarse/tck-pointer×291/tck-rem×86 双指针适配 [L4§08] | 无 Shadow DOM；全局 style 注入 + `.card-v2` 类前缀隔离 | **缺失**：无影子根隔离，样式冲突风险由类名纪律承担 |
| D6 | 组件栈 | widget.mjs=编译后 React.createElement；依赖仅 react + @todayai-labs/tck；导出 `{X as default, manifest}` [L4§06] | 零依赖 IIFE DOM 渲染器；无 React、无 defineManifest/Action | 技术栈完全不同（可接受的自研等价，但无 manifest 代码内定义约定） |
| D7 | 动作面 | 6/6 v3 卡片 slots.actions 全为 chat.composer.fill（variant primary、color sky）；卡片零写操作 [L4§07/M4-它] | 三动作：+web.open、+connector.navigate；variant +secondary；color +red | **放宽**：扩展了原版"只填充输入框"的约束（超集） |
| D8 | 卡片类型 | 37 feed + 1 测试样例；com.today.feed.*×24 / com.today.pinned-feed.*×13；sizes 37×["fill-auto"]+1×["1x1","2x1"] [L4§04/§05] | kind 8 种语义域（weather/brief/news/market/health/task/memory/insight），type 恒为 feed；sizes 允许 fill-auto/1x1/2x1 | 分类体系不同：原版按 id 前缀（feed vs pinned-feed），我们按语义 kind |
| D9 | 存储架构 | 浏览器 IndexedDB 9 库（Dexie）+ 服务端唯一真相源；本地=镜像，随用随弃 [L7§00/§05] | 服务端 SQLite 单库（app.sqlite）即真相源；无 IndexedDB/Dexie/镜像层 | **方向性差异**：原版客户端镜像架构，我们是服务端库（H5 原型无客户端持久层） |
| D10 | 表与迁移 | canonical-chat 7 活表（scopeKey+conversationId 复合键）+ v1→v8 八版演进（v5 序号→段、v7 删 taskSnapshots）[L7§03] | app.sqlite 实际 0 行 schema_migrations（未初始化）；启动应用 001–043 共 40+ 迁移、约 50 张服务端表（batches/widgets/briefs/events/tasks/memories…） | 表名/键/演进史全不同；无消息「段」模型、无 scopeKey 组合键 |
| D11 | 卡片缓存键 | 6 维度 clientCardRevision(userId+batchId+cardId+cardType+schemaVersion+dataRevision)，任一变化即失效 [L7§7.2] | schemaV2/feed 响应无 clientCardRevision 结构（卡片随批内联直发） | **缺失**：无客户端卡片缓存与精确失效机制 |
| D12 | 生命周期 | 生成→打包→SHA-384 命名→format 门→integrity 3 文件→Shadow DOM→fill 输入框→6 维缓存失效（见第五节） | 契约生成(presentCardContract)→validateCardV2 校验→HTTP 内联下发→DOM 渲染→反馈(adjust/report) | 缺内容寻址、缺 re-baked 版本烘焙环节、缺缓存键；多了反馈回路（原版 M4-它注明卡片零写操作） |
| D13 | manifest 字段 | id 双前缀(com.today.feed./pinned-feed.)、version 全 0.1.0、engines={"abi":"v1"}、summary 自然语言摘要 [L4§04] | id 正则 `[A-Za-z0-9._-]{1,100}`、version 整数≥1、engines.abi="json-card/v2"、summary≤2000 | 数值语义全面不同 |
| D14 | 隔离粒度 | 库名 `baseName:scope:...:userId` 多用户/命名空间隔离 + 切换用户三退避删除 [L7§02] | SQLite 单文件 + owner_id 列隔离（037_owner_isolation.sql 等） | 机制不同（库级后缀 vs 行级列），隔离目标一致 |

---

## 八、证据完备性声明

- 两份 HTML 均全文逐行读完（569 + 685 行），无跳读。
- 逐字引用均直接复制自原文 pre/table 块；引号内为原文，未做改写。
- 「我们实现」侧事实：schemaV2.js 全文读；card-v2-renderer.js 读 L1-200 并 grep 核实无 Shadow DOM/React 依赖；app.sqlite 经 Python sqlite3 实测（sqlite_master 全量 + schema_migrations 行数 + integrity_check）。
- 未覆盖/待核：原版卡片生命周期无独立章节（第五节为证据拼接，已在文中声明）；card-v2-renderer.js L201-2199 渲染细节未逐行比对（与本次五个提取项无直接关联）；我们 43 个迁移未逐文件展开（只列代表性表名）。
- 本报告未修改任何代码文件。
