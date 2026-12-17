# Phase 2A / 2B-1 / 2B-2 / 2C-1 — 只读 Turn Engine（日程 + 任务）、shadow 入口与手动探针契约 / 边界 / 验证口径

> 文档：`task-63`（Phase2A 只读验证文档；按 task-62 / task-63 实现校正）+ `task-73`（Phase2B-1 最终收敛：严格性加固 + shadow 薄入口，**不含 claimGuard**）+ `task-75` / `task-77`（Phase2B-2：手动只读 shadow 探针 CLI，非生产）+ **`task-80` / `task-82`（Phase2C-1：只读任务域 `turnEngine/taskState.js` + 第二只读工具 `get_task_state` + 两 reader 必填 / loop·shadow·probe 适配；task-81 加固 / task-82 文档：taskState 脏 id 标量规则 + 已有源码静态只读边界测试；按 task-78/79/81 最终实现）**。只写 `docs/plan/stability-convergence/**`；不改代码 / package / manifest / test，不提交。
>
> 代码基线：HEAD **`0e80a2a2`**（Phase2C-1 已合入；此前 Phase2B-2 已随 `6c91f398`、Phase2B-1 已随 `1e0c6985`、Phase2A 已随 `f9ca8e68` 合入）；当前工作树 **（未提交，待复审 / 验证；HEAD 仍 `0e80a2a2`，工作树改动待提交）**：**task-81 加固 = `turnEngine/taskState.js` 脏 id 标量规则 + `turn-task-state.test.mjs` 源码静态只读边界 / 脏 id 防护（11→13 tests）+ `scripts/p5-manifest.json`（仅 task-state test hash / cases 5289；taskState.js 源码 hash 不在 p5 manifest）**；Phase2C-1 本体（`taskState.js` / `get_task_state` / 两 reader 必填 / shadow·probe 适配）已随 `0e80a2a2` 合入；`turn-task-state.test.mjs` **11→13（+2）**；`turn-engine.test.mjs` **43**，`turn-shadow-probe.test.mjs` **25**，`turn-state.test.mjs` **8**；定向 87→**89**；`scripts/p5-manifest.json` 5287→**5289**（+2；`files` **623** 不变；patterns **629**；Phase2C-1 增量 +22→**+24**：任务测试 13（11+2）+ engine +10 + probe +1；累计 +89）；`archtest/fiveLayers.mjs` additions **5 文件**（size **417**）；`archtest/layer-review.json` **417 entries（行）**；evidenceLine **state31 / tools281 / loop267 / taskState69 / shadow34**（未变）；**无 `claimGuard`**（已撤回，见 §6.1）；**无生产接入**。
>
> 文档状态：**Phase2A 已随 `f9ca8e68`、Phase2B-1 已随 `1e0c6985`、Phase2B-2 已随 `6c91f398` 合入（待复审 / 验证）；Phase2C-1 已随 `0e80a2a2` 合入（待复审 / 验证）；当前工作树 task-81 加固（taskState.js / turn-task-state.test.mjs / manifest，未提交，待复审；HEAD 仍 `0e80a2a2`，工作树改动待提交）**。定向测试 **89/89**（turn-state **8** + turn-engine **43** + turn-shadow-probe **25** + **turn-task-state 13**；loop/tools 与 probe 单元测试全 fake；turn-state / turn-task-state 真实临时 SQLite；无真实 LLM）、**archtest 20/20**（task-82 / Lead 实测口径，文档 Agent 未重复运行）；P5 全量 / build 由 Lead 实跑（待补结果）。**仍非生产接入：不接生产聊天 / 路由 / UI / reply、不调真实 LLM、不读写生产 DB、不返回用户路径；探针是手动 CLI，不是生产 shadow hook / 自动 A/B 对比。**

## 1. 目标与范围

**Phase 2A = 只读日程垂直切片的最小 Turn Engine 验证**：用确定性代码把“模型只能只读读取当前账号日程状态、首轮必须先读、不能写入”做成可单测的小闭环。**Phase 2B-1（最终收敛）= 严格性加固（actor / response.ok / 出站深拷贝 / nowMs 安全范围 / `validateReadOnlyTurnInput` 导出）+ 只读 shadow 薄入口（`shadow.js`，先预校验再转调 loop）**；**Phase 2B-2 = 手动只读 shadow 探针 CLI（`scripts/turn-shadow-probe.mjs`），仅人工开发验证，不是生产 shadow hook、不是自动 A/B 对比、不接聊天 / 路由 / UI**；**Phase 2C-1 = 只读任务域**——新增 `turnEngine/taskState.js`（`readTurnTaskState` 经 `application/tasks.listTasks` 新鲜读当前 actor 任务）+ `get_task_state` 第二只读工具 + `readScheduleState` / `readTaskState` 两 reader 必填 + loop / shadow / probe 适配。**仍不是生产接入 / 真实 LLM / 写入能力 / 真实 shadow 接线。**

**在范围内**

- L3 只读读取模型 `readModels/turnState.js`：从真实 `eventStore.listScheduleEvents` 新鲜读取当前 actor 的活跃日程快照（Phase2A，已随 `f9ca8e68` 合入）。
- **L4 只读任务读取模型 `turnEngine/taskState.js`（Phase2C-1 新增；详见 §10）**：`readTurnTaskState(actor,{nowMs,limit=50})` 经 **`application/tasks.listTasks(actor, limit+1)`** 每次**新鲜读取当前 actor 的全部任务**（含 `done` / `cancelled` 等各状态；**最新在前**，store 现有 rowid DESC 顺序）；authn 按 actor、demo / 旧模式沿用 store 单 owner 口径；仅投影 **10 键白名单**（`id/title/status/disposition/dueAt/completedAt/updatedAt/createdAt/projectId/version`；**`id` 仅非空 string 原值保留、不 trim / 不改写；对象 / 数组 / 数字 / 布尔 / 空串 / 纯空白 / null → null，不透传复合对象秘密；其余字段仅安全标量**；无 `description` / `result` / `checkpoint` / `owner` 等）；`hasMore` 用 `limit+1`；`actor` 非空 string（`TypeError` `TURN_TASK_STATE_INVALID_ACTOR`）/ `limit` 1..50 整数（`RangeError` `TURN_TASK_STATE_INVALID_LIMIT`）/ `nowMs` 有限（`RangeError` `TURN_TASK_STATE_INVALID_NOW`）；读取异常原样上抛不吞；无缓存；初始化后读取零写；测试 **13**（task-80 时 11 + task-81 加固 +2：源码静态只读边界、脏 id 防护）。
- L4 只读工具层 `turnEngine/tools.js`：**两个只读工具 `get_calendar_state` / `get_task_state`**（`TURN_READ_TOOL_NAME` / 新 `TURN_TASK_READ_TOOL_NAME`），同 schema（`query≤80` / `limit 1..50` 默认 20 / `additionalProperties:false`）+ 严格参数校验 + 安全字段投影 + 只读失败码；任务白名单 `TURN_TASK_FIELDS` 10 键；query 按标题 / 名称（title / name）不区分大小写子串过滤；任务读取失败 → `TURN_READ_FAILED` 固定文案 **“读取当前任务状态失败。”**；写 / 未知工具仍 `TURN_TOOL_NOT_ALLOWED` 0 读取；`readScheduleState` 与 `readTaskState` 两 reader 都必填注入；无写函数 / 零 import。
- L4 最小原生 tool-call 循环 `turnEngine/loop.js`：**`readTaskState` 与 `readScheduleState` 同为必填函数**（旧调用缺即 `TypeError`；shadow / probe 缺即 `SHADOW_INVALID_INPUT`）；首轮 `required` **任一允许只读工具成功读一次即可**（`get_calendar_state` 或 `get_task_state`）→ `auto` 后续轮 → 回填 tool 结果 → 最终回答；两 reader 均传给 `executeReadOnlyTurnTool`；轮数 / 单轮调用数 / 历史 / 依赖全部有界；Phase2B-1 严格性（actor、`response.ok`、深拷贝、nowMs、`validateReadOnlyTurnInput`）保留；**6 失败码不变**；prompt 更新为两工具 / 两域读取事实 / 禁写；错误文案更新为“读取当前日程或任务状态失败…” / “模型未先读取当前日程或任务状态…” / allowed 列表两工具；**最终回答仍不做内容检测（无 claimGuard）**。
- **L4 shadow 薄入口 `turnEngine/shadow.js`**（Phase2B-1 新增，仅 import `./loop.js`）：`runShadowReadOnlyTurn(options)` **先 `validateReadOnlyTurnInput` 预校验再转调 `runReadOnlyTurn`**（全部依赖注入，**`readTaskState` 随 options 透传**），返回 `{...turnResult, mode:TURN_SHADOW_MODE('shadow'), readOnly:true}`（后置固定）；仅入口预校验失败 → `SHADOW_INVALID_INPUT`（含缺 `readTaskState`；固定中文、不调用依赖）；通过后运行时异常 → `SHADOW_FAILED`（固定文案、不回显原错、不宣称未调用模型）；不自行调真实 LLM / DB、不接生产、不返回用户路径。
- **手动只读 shadow 探针 CLI `scripts/turn-shadow-probe.mjs`**（Phase2B-2；Phase2C-1 适配；详见 §9）：人工从 stdin 读单个 JSON `{actor,text,history?,nowMs?}`（≤64KiB），按门禁加载真实 `lib/llm.complete` + `readTurnScheduleState` + **`readTurnTaskState`**，调用 shadow 薄入口并输出安全 stdout report；**非生产 shadow hook / 非自动 A/B 对比 / 非默认启动 / 不接 chat·路由·UI·reply / 不返回用户路径**；门禁 / 双诊断窗口 / stderr 空 / report 形状不变；**probe tests 24→25**（新增任务专用一轮成功；report 不泄任务全量）；无 layer additions（script 不进层图）。
- 对应测试与架构登记：`turn-state.test.mjs`（8）、`turn-engine.test.mjs`（**43** = Phase2A 24 + Phase2B-1 9 + **Phase2C-1 10**）、`turn-shadow-probe.test.mjs`（**25** = 24 + **1**）、**`turn-task-state.test.mjs`（11）**；`fiveLayers.mjs` additions **5 文件**（state3 / tools4 / loop4 / taskState4 / shadow4；**size 417**）、`layer-review.json` **417 entries（行）**（evidenceLine **state31 / tools281 / loop267 / taskState69 / shadow34**）；`package.json` `p5TestFiles` **+1**（patterns **629**）、`scripts/p5-manifest.json` 新增 `turn-task-state.test.mjs`（`cases` **5289**、`files` **623**）。

**明确不在范围内（不要写成已做 / 已发布）**

- **未接入生产聊天 / 路由 / UI / chat/reply**；未接 `lib/tools` runner、未创建任何新 HTTP 路由；**shadow 薄入口不返回用户路径**，调用方只能用于离线对照 / 评测 / 日志审计，不得把返回的 content 直接展示或当作已生效动作。**探针 CLI 是手动开发 / 人工验证工具：不是生产 shadow hook、不是自动 A/B 对比 / 自动评测、不默认启动、生产代码不得 import / 调用；不得说成已完成生产 shadow 对比或已接真实聊天。**
- **不调真实 LLM**：`callModel` 全部依赖注入；**loop/tools 与 probe 单元测试全 fake；turn-state / turn-task-state 真实临时 SQLite**；无模型 SDK / 网络调用；**真实 LLM E2E / 真实聊天未做**。CLI 只有在显式配置 `DEEPSEEK_API_KEY`（`sk-` 前缀）+ `REAL_MODEL_ENABLED=1` 时才可能经 `lib/llm.complete` 调真实模型；未配置时固定拒绝（不静默走 mock）。
- **不开放任何真实写入**：没有 create / update / delete / set reminder / task / memory 写工具或写函数；任务域仅**只读列表**（不 create / update / complete / cancel / delete / claim 任务）；不调用写 store / kernel / ledger / 通知 / 提醒投递。**只读安全边界 = 工具 allowlist（仅 `get_calendar_state` 与 `get_task_state`）+ 无写工具 / 无写函数 + 依赖注入 + 静态无写入口；不把 system prompt / 任何文本检测 / 探针脚本当作安全边界。**
- **不读写生产 DB**：`readTurnScheduleState` 只读 `listScheduleEvents` 查询；`readTurnTaskState` 只读 `listTasks` 查询；测试使用独立临时 SQLite / fake，不触碰生产 `data/app.sqlite`；shadow 不自行读库 / 写库。**探针 CLI 只应对临时隔离 `STORE_DATA_DIR`（或已初始化的隔离副本）运行；既有 `eventStore` / 任务 store ensure 在首次访问时可能创建 / 初始化空库 / 表**；不写业务 / 不写文件 / 不写 DB（除既有 ensure）。
- 不含记忆、提醒投递、流式输出、多用户其他域；不含生产多轮会话状态持久化；**任务域仅只读列表 / 查询，不含任何任务写操作或执行 / 认领动作**。
- **下一步才是真正的 shadow 接线 / 受控接入与更多域**（Phase2B-1 只提供严格性 + shadow 薄入口；Phase2B-2 只提供手动 CLI 探针；Phase2C-1 只读日程 + 任务两域的只读工具 / 读取模型；均不完成接线与产品化）。
- **范围裁决（已撤回，不是本轮功能）**：曾评估 deterministic 写入完成声明检测（claimGuard）；多轮独立复审发现基于正则 / 词表的声明检测持续存在自然句误杀 / 漏判，决定**不发布、已撤回集成**。`turnEngine/claimGuard.js` **不存在**，loop 不调用 guard，**无 `TURN_WRITE_CLAIM_BLOCKED` / 该错误码**，最终回答仅校验非空字符串并**原样返回**；未来若要声明层防护需另行设计（不在本轮）。详见 §6.1。

## 2. 文件 / 层级 / 登记

| 文件 | 层级 | 角色 | 关键导出 / 证据位置 |
|---|---|---|---|
| `server/tomorrow/readModels/turnState.js` | **L3** | 只读日程状态读取模型（真实 eventStore 快照投影，无缓存 / 无写） | `readTurnScheduleState`（`:31`）；`layer-review` evidenceLine **31** |
| `server/tomorrow/turnEngine/taskState.js` | **L4** | **Phase2C-1 新增 / task-81 加固**：只读任务状态读取模型（真实 `application/tasks.listTasks` 新鲜读取当前 actor 全部任务，含 done/cancelled，最新在前；10 键白名单；**id 仅非空 string 原值保留，脏 id→null；其余字段仅安全标量**；`hasMore=limit+1`；无缓存 / 无写） | `readTurnTaskState`（`:69`）；`layer-review` evidenceLine **69**；**已有源码静态只读边界测试 `turn-task-state.test.mjs:562`** |
| `server/tomorrow/turnEngine/tools.js` | **L4** | 只读工具层：两个 allowlist 工具 **`get_calendar_state` / `get_task_state`**、同口径参数 schema / 校验、events/tasks 白名单、只读失败码；Phase2B-1 严格 actor / nowMs；两 reader 必填 | `executeReadOnlyTurnTool`（`:281`）、`TURN_TASK_READ_TOOL_NAME='get_task_state'`、`TURN_TASK_FIELDS`、`TURN_READ_TOOLS`；evidenceLine **281** |
| `server/tomorrow/turnEngine/loop.js` | **L4** | 最小只读原生 tool-call 循环：强制首读（任一允许只读工具）/ 两 reader 必填 / tool 回填 / 失败 fail-closed / 历史·轮数有界；Phase2B-1 严格性；**无 guard 集成 / 6 失败码**；prompt 两工具 / 两域 | `validateReadOnlyTurnInput`（`:219`）、`runReadOnlyTurn`（`:267`）、`buildTurnSystemPrompt`；evidenceLine **267** |
| `server/tomorrow/turnEngine/shadow.js` | **L4** | **Phase2B-1 新增**：shadow 只读薄入口（仅 import `./loop.js`；先 `validateReadOnlyTurnInput` 再只转调 `runReadOnlyTurn`；`readTaskState` 随 options 透传；仅入口校验失败 `SHADOW_INVALID_INPUT`；运行时异常 `SHADOW_FAILED`；不抛；不接生产；不附加任何内容检测 / 拦截） | `TURN_SHADOW_MODE='shadow'`（`:28`）、`runShadowReadOnlyTurn`（`:34`）；evidenceLine **34** |
| `scripts/turn-shadow-probe.mjs` | 脚本（非层模块；**不进层图**） | **Phase2B-2 新增 / Phase2C-1 适配**：手动只读 shadow 探针 CLI；**无 layer additions**；导出函数只用调用方注入依赖（单测全 fake）；只有 CLI main 注入真实 `lib/llm.complete` / `readTurnScheduleState` / **`readTurnTaskState`** | `runTurnShadowProbe`、`TURN_SHADOW_PROBE_VERSION=1`、`TURN_SHADOW_PROBE_MODE='shadow'`、`TURN_SHADOW_PROBE_MAX_STDIN_BYTES=65536`、`TURN_SHADOW_PROBE_MAX_ACTOR_LENGTH=256`、`TURN_SHADOW_PROBE_INPUT_KEYS`、`TURN_SHADOW_PROBE_ERRORS`；**无 layer-review entry** |
| `server/tomorrow/turn-state.test.mjs` | 测试 | L3 日程读取模型测试（8 个 test；真实 eventStore + 临时 SQLite；Phase2A 起不变） | `turn-state.test.mjs` 8 |
| `server/tomorrow/turn-task-state.test.mjs` | 测试 | **13 tests**（Phase2C-1 新增 11 + **task-81 加固 +2**：**源码静态只读边界 :562**、**脏 id 防护 :603**）：真实临时 SQLite；两 owner 隔离 / 全量（含 done/cancelled）/ 10 键白名单排除 / 字段投影（**id 仅非空 string 原值保留，脏 id→null**）/ limit-hasMore / 默认 50 上限 / 非法 actor·limit·nowMs / 新鲜读取（改标题·到期·状态·标完成）/ 不共享可变引用 / 已初始化读取零写 / 读取失败原样上抛；静态边界与脏 id 测试见 §10.1 | `turn-task-state.test.mjs` **13** |
| `server/tomorrow/turn-engine.test.mjs` | 测试 | tools + loop + prompt + 静态依赖 + Phase2B-1 9 + **Phase2C-1 新增 10**（两工具 schema、`get_task_state` 合法调用 / 默认边界 / 严格参数与写工具拒绝 / 任务读失败；loop 任务专用首轮 required / 混用两工具逐条回填 / 任务读失败 / 写任务工具整批 0 读 / 两 reader 必填；shadow 任务透传）**（共 43 个 test = 33 + 10；Phase2A 24 + Phase2B-1 9 保留）** | `turn-engine.test.mjs` 43 |
| `server/tomorrow/turn-shadow-probe.test.mjs` | 测试（不进 runtime 图） | **Phase2B-2 新增 / Phase2C-1 适配 25 tests**：probe 成功 / 工具审计 / 失败码透传 / 敏感不泄漏 / history 清洗 / nowMs / 无真实 DB / 非法输入 / 注入不可覆盖 / 静态边界 / CLI 门禁 / 坏 JSON / 非法字段 / 超 64KiB / import 守卫 / **task-76 新增 4**（provider 失败 CLI / emitWarning 窗口 / console 窗口 / 导出 helper 不吞并发 warning·console） / **Phase2C-1 新增 1**（只调 `get_task_state` 一轮成功：任务 reader 收到 actor/nowMs/limit:50、日程 reader 0 次、report 不泄任务全量） | `turn-shadow-probe.test.mjs` 25 |

- `server/tomorrow/archtest/fiveLayers.mjs`：`additions.set` 登记 **5 个文件**（`readModels/turnState.js` → 3；`turnEngine/tools.js` → 4；`turnEngine/loop.js` → 4；`turnEngine/taskState.js` → 4；`turnEngine/shadow.js` → 4）；**additions size 417**；`scripts/turn-shadow-probe.mjs` 为手动 CLI 脚本，不进层图；probe test 不入 runtime 图。
- `server/tomorrow/archtest/layer-review.json`：**417 entries（行）**（覆盖全部 additions）；`evidenceLine` 分别为 **state 31 / tools 281 / loop 267 / taskState 69 / shadow 34**（与源码导出行逐字对齐）；**无 claimGuard 层登记**。
- `package.json` 的 `p5TestFiles` **+1**（新增 `server/tomorrow/turn-task-state.test.mjs`；patterns **629**）；`scripts/p5-manifest.json` 的 `files` / `hashes` 新增该测试文件；manifest 当前 **`cases: 5289`**、**`files` 623**（5265/622 → **+24 cases / +1 file**）。

- 无新表 / 无迁移 / 无 dual-track 变更（不改 dual-track 文档）。
## 3. L3 读取模型：`readTurnScheduleState`

**签名**：`readTurnScheduleState(actor, { nowMs = Date.now(), limit = 50 } = {})`（同步函数；`turnState.js:31`）。

### 3.1 入参校验（fail-closed，显式抛错，不静默 clamp）

| 入参 | 合法条件 | 非法行为 |
|---|---|---|
| `actor` | 非空字符串（`trim()` 后非空） | **`TypeError`**，`error.code = 'TURN_STATE_INVALID_ACTOR'`（不读库） |
| `limit` | 整数 `1..50`；缺省 50；`50.0` 按整数接受 | **`RangeError`**，`error.code = 'TURN_STATE_INVALID_LIMIT'`（不 clamp、不读库、不写库） |
| `nowMs` | 有限数字且可形成合法 `Date`（缺省 `Date.now()`） | **`RangeError`**，`error.code = 'TURN_STATE_INVALID_NOW'`（不读库） |

- `actor` 必填非空字符串是**安全边界**：避免 authn 模式下缺失 actor 被 eventStore 当作 demo owner（`owner_id IS NULL`）读出 demo 行；demo / 账号 owner 口径**沿用 `eventStore.listScheduleEvents` 既有 `scheduleOwnerKey` 口径**，本模块不新增 demo 逻辑。
- `nowMs` 仅用于 `readAt` 投影（`new Date(nowMs).toISOString()`），**不改变查询过滤 / 排序**；读取模型不额外按 now 过滤过去日程。

### 3.2 读取与排序

- **每次调用**都直接调用真实 `listScheduleEvents(actor, { limit: limit + 1 })` 做**新鲜 SQLite 读取**；**无进程内缓存、无跨调用快照**。
- owner 隔离、软删过滤、排序由 eventStore 负责：`WHERE owner_id IS ? AND deleted_at IS NULL`、`ORDER BY start_at ASC, rowid ASC`；`actor` 仅按当前上下文传入。
- `limit + 1` 只用于判断 `hasMore`（`eventStore` 上限 500，远大于 51）；实际最多返回 `limit` 条。
- 读取异常 / 底层 SQLite 错误**原样向上抛出**，不 catch、不转成 `ok:true` 或空列表；入参校验先于读库。
- 无写操作、无写函数调用、无缓存写入、不修改存储；`reminders` 数组做复制，调用方修改返回值不影响后续读取或库内数据。

### 3.3 返回形状

```js
{
  ok: true,
  readAt,                    // new Date(nowMs).toISOString()
  timeZone: 'Asia/Shanghai', // 读取 / 日历口径，不是事件时区
  events: [{
    id, title, start, end, allDay, timeZone, repeat, reminders, version, updatedAt
  }],
  hasMore,                   // rows.length > limit（用 limit+1 探测）
  returned,                  // events.length
  limit                      // 生效值（回显）
}
```

- 事件字段**仅白名单**：`id / title / start / end / allDay / timeZone / repeat / reminders / version / updatedAt`；不外泄 `owner` / `deleted_at` / `location` / 来源锚点等内部字段。
- 每条 `event.timeZone` 才是事件自身时区；顶层 `timeZone: 'Asia/Shanghai'` 是读取 / 日历口径。
- `hasMore=true` 表示可能还有更多行（被 `limit` 截断）；`returned === events.length`；`limit` 回显生效值；恰好等于总数时 `hasMore=false`；返回的 `reminders` 为副本。

## 4. L4 只读工具层：`turnEngine/tools.js`（Phase2C-1：两个只读工具）

### 4.1 Allowlist 与 schema（两个只读工具）

- **允许工具仅两个：`get_calendar_state`（`TURN_READ_TOOL_NAME`）与 `get_task_state`（Phase2C-1 新 `TURN_TASK_READ_TOOL_NAME`）**；`TURN_READ_TOOLS` 深度冻结，OpenAI 风格 function-calling schema，两工具**同一参数口径**：
  - `query`：可选 string，最长 **80** 个字符；
  - `limit`：可选 integer，`1..50`，默认 **20**；
  - `additionalProperties: false`（仅 `query`、`limit` 两个键）。
- 不存在任何写工具 / 写函数；`isTurnReadToolName(name)` 仅接受与 `'get_calendar_state'` 或 `'get_task_state'` 完全相等的字符串（不做 trim / 大小写 / 别名宽容）；`task_create` / `task_complete` 等写工具名、未知工具名一律 `TURN_TOOL_NOT_ALLOWED`。
- 模型参数仅能影响 `query` 与 `limit`；`actor` / `nowMs` 只来自调用方上下文，**模型不能换账号或改时间**。

### 4.2 参数校验（`parseTurnReadToolArgs`，纯校验、不读）

- 接受 JSON 字符串或已解析普通对象；`undefined` 视为 `{}`；原始字符串最长 **2048** 字符。
- 字符串须为合法 JSON **对象**（空串 / 空白串 / 数组 / null / 标量 / 坏 JSON / 超长 → 非法）；对象须为普通对象（非数组、原型为 `Object.prototype` 或 `null`）；仅允许自有键 `query`、`limit`（未知键 / Symbol / 原型污染键等均非法）。
- `query`：必须 string 且 `length <= 80`；`trim()` 后为空视为不过滤（`query:null`）；非空则 trim 后**日程按事件 `title`、任务按 `title`（兼容仅带 `name` 的快照）做大小写不敏感子串过滤**。
- `limit`：必须为整数 `1..50`（number 且 integer）；缺省 20。
- 任一非法 → `{ok:false, code:'TURN_TOOL_ARGS_INVALID', message}`，**不读取**；`args` 是白名单原参数浅拷贝。

### 4.3 执行（`executeReadOnlyTurnTool(name, rawArgs, { readScheduleState, readTaskState, actor, nowMs })`，`:281`）

执行顺序（确定性代码兜底）：

1. **上下文合法时，allowlist 先于参数解析 / 读取**：先校验注入上下文（**缺 `readScheduleState` 或缺 `readTaskState`** / actor 非非空 string / nowMs 非法 → `TypeError`，见下）；上下文合法后，名称不是 `get_calendar_state` / `get_task_state`（未知 / 写工具名 / 空白 / 非字符串）→ `{ok:false, code:'TURN_TOOL_NOT_ALLOWED', message}`，**0 读取**、不解析参数、不执行。
2. **参数校验**：非法 → `{ok:false, code:'TURN_TOOL_ARGS_INVALID'}`，**0 读取**。
3. 仅合法后才按工具分支调用对应注入 reader：**`get_calendar_state` → `readScheduleState(actor,{nowMs,limit:50})`；`get_task_state` → `readTaskState(actor,{nowMs,limit:50})`**；**每次工具执行新鲜读取，不缓存**；固定向上游要 50 条（`TURN_READ_MAX_LIMIT`），再在本层做 query 过滤与最终 `limit` 截断。
4. 读取抛错 / 返回非对象 / `ok !== true` / 对应集合非数组 → `{ok:false, code:'TURN_READ_FAILED', message}`：
   - 日程：`'读取当前日程状态失败。'`（`events` 非数组同）；
   - **任务：`'读取当前任务状态失败。'`（`tasks` 非数组同）**；
   - 均为固定安全文案，不泄露原始异常 / 路径 / 空数据猜测；空日程 `events: []` / 空任务 `tasks: []` 是合法读取。
5. 成功返回：
   - 日程：`{ok:true, events, returned, hasMore, readAt, timeZone}`；`events` 仅 `TURN_EVENT_FIELDS` 白名单（`id/title/start/end/allDay/timeZone/repeat/reminders/version/updatedAt`）；
   - **任务：`{ok:true, tasks, returned, hasMore, readAt, timeZone}`；`tasks` 仅 `TURN_TASK_FIELDS` 10 键白名单**（`id/title/status/disposition/dueAt/completedAt/updatedAt/createdAt/projectId/version`；**`id` 仅非空 string 原值保留（不 trim / 不改写），对象 / 数组 / 数字 / 布尔 / 空串 / 纯空白 / null → null**；`description/result/checkpoint/owner` 等正文 / 内部字段与任何非标量值剥离）；`title` 来自任务 title、缺少时安全回退 name；
   - `hasMore = matched.length > parsed.limit || snapshot.hasMore === true`（被 limit 截断，或上游 50 条快照本身被截断）；`returned` 为返回条数；
   - `readAt` / `timeZone` 缺失时安全回退为 `new Date(nowMs).toISOString()` / `'Asia/Shanghai'`。
- 仅当**注入上下文本身非法**才抛 `TypeError`（编程错误，不是模型可触发路径）：**缺 `readScheduleState` 或缺 `readTaskState`**；`actor` 不是非空字符串（空串 / 纯空白 / 数字 / 对象 / 布尔 / null / undefined 均拒绝）；`nowMs` 非有限 / 非 number / 超出 Date 范围 / `nowMs+8h`（上海墙钟）溢出（安全范围 `[-8.64e15, 8.64e15−8h]`，见 §6.2）。
- **零模块 import**（无 fs / db / 网络 / LLM / readModels）；唯一读依赖是注入的两个 reader；无写入口。

### 4.4 失败码（tools 层）

| code | 触发 | 读取次数 |
|---|---|---|
| `TURN_TOOL_NOT_ALLOWED` | 名称非 `get_calendar_state` / `get_task_state`（含写工具名、未知、空白、非字符串） | **0** |
| `TURN_TOOL_ARGS_INVALID` | 参数非合法 JSON 对象 / 未知字段 / 类型错误 / query 超 80 / limit 非 1..50 整数 / 原始 args 超 2048 等 | **0** |
| `TURN_READ_FAILED` | 注入读取抛错 / 非对象 / `ok !== true` / 对应 `events` 或 `tasks` 非数组（日程固定 `读取当前日程状态失败。` / 任务固定 `读取当前任务状态失败。`） | 0（失败当次不计成功读取） |

## 5. L4 Turn 循环：`turnEngine/loop.js`

**签名**：

```js
// loop.js:219 导出；入口校验集中于此（非法 → 固定中文 TypeError，0 依赖）
validateReadOnlyTurnInput(options = {})

// loop.js:267；入口第一行调用 validateReadOnlyTurnInput(options)
runReadOnlyTurn({
  actor, text, history = [], nowMs = Date.now(),
  callModel, readScheduleState, readTaskState,   // 两 reader 同为必填函数
  maxToolRounds = 4, maxToolCallsPerRound = 3, maxHistory = 12,
} = {})
```

### 5.1 依赖注入与模块边界

- `callModel`、**`readScheduleState`、`readTaskState` 全部由调用方注入，两 reader 同为必填**；`loop.js` 只 `import` 同层 `./tools.js`，**不 import** `lib/llm` / `fs` / db / 网络 / `readModels` / 写入口 / 任何 guard；无 `require` / 动态 import / re-export；**无内容检测 / 拦截 / claimGuard 集成**。
- `tools.js` **零 import**；`shadow.js` 仅 `import ./loop.js`（`runReadOnlyTurn` + `validateReadOnlyTurnInput`）；**`taskState.js` 仅 `import { listTasks } from '../application/tasks.js';`——已有 `turn-task-state.test.mjs` 源码静态只读边界测试（`:562`）断言唯一 import 逐字为该字面量、唯一模块说明符、无其它 import / require / 动态 import / import.meta / createRequire / export-from**；各模块均无 `process.env` 开关、无缓存、无写函数、无写动词命名导出。
- `loop.js` 导出：`runReadOnlyTurn`（`:267`）、**`validateReadOnlyTurnInput`（`:219`，供 shadow 区分入口参数校验失败 vs 运行时异常）**、`buildTurnSystemPrompt`、`DEFAULT_MAX_TOOL_ROUNDS` / `DEFAULT_MAX_TOOL_CALLS_PER_ROUND` / `TURN_HISTORY_LIMIT` / `TURN_ERROR_CODES`。
- 现有静态测试验证导出的运行时面固定、只读工具 allowlist 为 `get_calendar_state` 与 `get_task_state`、无写工具名；`shadow` 只转调 loop、不自行调 LLM/DB、不附加任何内容检测；**静态依赖边界覆盖 tools / loop / shadow（及 probe）与 `turn-task-state.test.mjs` 对 `taskState.js` 的源码静态只读边界（`:562`；已有静态测试锁定，不再有“人工核对 / 静态断言缺口”口径）**。

### 5.2 入参校验（`validateReadOnlyTurnInput(options)` 导出；编程错误 → `TypeError`，不调用任何依赖）

- **集中校验**：`validateReadOnlyTurnInput(options = {})`（`:219`）负责全部入口校验并返回规范化字段；`runReadOnlyTurn(options = {})`（`:267`）入口第一行调用它，非法即抛 `TypeError`、**0 依赖调用**；`shadow.js` / probe 也先调用同一函数。
- **Phase2B-1 严格口径 + Phase2C-1 两 reader**：`options` 必须为非 null / 非数组对象（null / 数组 / 原始值 / 函数等 → 固定中文 `TypeError`，不泄露原生英文错误）；`actor` 仅为非空字符串（`trim()` 后非空；空串 / 纯空白 / number / object / bool 等一律 `TypeError`、零依赖调用；合法字符串原样透传、不擅自 trim / 改写；与 `tools` / `turnState` / `taskState` 的非空 string 口径一致）。`text` 非字符串或 trim 后为空；`callModel` 非函数；**`readScheduleState` 与 `readTaskState` 均为必填函数**（缺任一 / 非函数即 `TypeError`、0 依赖；**旧调用只传 readScheduleState 会被拒绝；shadow / probe 缺 readTaskState 归 `SHADOW_INVALID_INPUT`**）；**`nowMs` 非有限 number / 超出 Date 范围 / `nowMs+8h` 溢出（安全范围 `[-8.64e15, 8.64e15−8h]`）**；`maxToolRounds` / `maxToolCallsPerRound` 非正整数；`maxHistory` 非非负整数；`history`（非 undefined/null 时）非数组 → 抛 `TypeError`，不调用依赖。
- `history` 只接受 `{role:'user'|'assistant', content:string（trim 后非空）}`；`system` / `developer` / `tool`、非字符串 / 数组 content、空内容、非对象项一律丢弃；只取最近 `maxHistory`（默认 **12**）条并重建为仅 `{role, content}` 新对象，**剥离调用方塞入的 `tool_calls` / `tool_call_id` / `name` 等全部字段**。
- 当前用户 `text` 永远排在 messages 最后。

### 5.3 模型请求 / 响应契约

- 每次调用 `callModel({ messages, tools: TURN_READ_TOOLS, toolChoice, temperature: 0 })`：`TURN_READ_TOOLS` 含**两个只读工具** `get_calendar_state` 与 `get_task_state`。
  - **首次（`modelCalls === 0`）`toolChoice: 'required'`**，强制先调用允许的只读工具（任一即可）；**任一允许只读工具成功读取一次即可满足 required（`get_calendar_state` 或 `get_task_state`；不再要求必须读日程）**；
  - 之后每次 `toolChoice: 'auto'`（仍带同一 tools，允许继续按需读取）；`temperature` 始终 0。
  - `messages` 为当次**深拷贝**快照：`[system, ...最近合法 history(user/assistant 纯文本), user(text), (assistant 带 tool_calls 深拷贝, role:'tool' 回填)...]`；出站 `tool_calls` 逐层复制（WeakMap 兜底循环引用）；`callModel` 修改收到的嵌套对象 / 数组不会污染内部 messages 或后续轮次；内部仍保存模型返回 `tool_calls` **原文**。
- 模型响应：`{ ok?, content?, toolCalls: Array<{id, type:'function', function:{name, arguments}}> }`：
  - **Phase2B-1 `response.ok` 严格口径**：仅 `undefined` 或 `=== true` 可继续；`false` / `0` / `'false'` / `null` / `''` / `1` / `'true'` / 对象 / 数组等任何其他值 → **`TURN_MODEL_FAILED`**；抛错或 reject / 非对象 / 数组 / 缺 `toolCalls` 数组同样 `TURN_MODEL_FAILED`。
  - `toolCalls` 非空：先检查轮数 / 单轮调用数，再整批 ① 名称 allowlist（两工具）→ ② envelope → ③ 参数严格校验（同一 `parseTurnReadToolArgs`）；允许两工具同轮混用，**逐条回填各自结果**；两个 reader 均传入 `executeReadOnlyTurnTool`，按工具名各自新鲜读取（不串读 / 不缓存）。
  - `toolCalls` 为空：若尚未成功读取（`reads === 0` 或 `rounds === 0`）→ **`TURN_REQUIRED_READ_MISSING`**，固定文案 **“模型未先读取当前日程或任务状态，已拒绝直接作答。”**（模型直接作答 / 自称已读取 / 自称已写入都不算读取）；若已至少成功读一轮且 `content` 为非空字符串 → 成功最终回答，**仅校验非空字符串并原样返回**（不做任何写入声明 / 内容检测；无 guard）；空 / 非字符串 content → `TURN_MODEL_FAILED`。
- **整批全有或全无**：某轮任一调用未知 / 写工具 → 整批 **0 读取**（两 reader 均不触发）、`TURN_TOOL_NOT_ALLOWED`、不执行任何工具、不再调模型；任一参数非法 → 整批 `TURN_TOOL_ARGS_INVALID`、0 读取；任一读取失败 → `TURN_READ_FAILED`，固定文案 **“读取当前日程或任务状态失败，未完成本轮回答。”**，不回填失败结果、不再调模型；写任务工具（如 `task_create` / `task_complete`）同样整批拒绝。
- 成功执行时：内部 `assistant` 消息回填 `{role:'assistant', content: string|null, tool_calls: rawToolCalls}`（原文同一数组引用，不重建 / 不归一）；出站给 `callModel` 时深拷贝；每个调用回填 `{role:'tool', tool_call_id: rawCall.id, content: JSON.stringify(result)}`；每次调用都新鲜调用对应 reader（不缓存，多轮多调用各自读取最新状态）。

### 5.4 轮数 / 调用数上限

- `maxToolRounds`（默认 **4**）：**模型请求轮次**上限；`maxToolCallsPerRound`（默认 **3**）：单轮工具调用数上限；总工具执行数 ≤ 4×3=12（每次工具调用对应一次读取，两个 reader 合计）；模型调用最多 5 次（4 次工具轮 + 最终回答轮）。
- 单轮工具调用数 > 3 或已用满 4 轮仍要工具（第 5 次模型调用要求工具）→ `TURN_MAX_TOOL_ROUNDS`，不读、不再调模型；恰好用满 4 轮读取后，第 5 次模型调用如给最终回答（`toolCalls:[]`）仍合法。
- **空 final / 非字符串 final / 模型失败**：`TURN_MODEL_FAILED`；未读前的任何最终回答：`TURN_REQUIRED_READ_MISSING`。
- **每个失败分支均不返回 `content`**；`callModel` 只在需要时调用，单轮失败不重试。

### 5.5 系统 prompt（`buildTurnSystemPrompt(nowMs)`，`:142`）

纯函数；**Phase2B-1 严格 nowMs**：须为有限 number 且安全范围 `[-8.64e15, 8.64e15−8h]`（`8.64e15 − 28,800,000`），`nowMs` 与 `nowMs+8h` 均可构造合法 Date；否则抛 `TypeError`，**不输出 NaN 墙钟**。包含：

- 当前 UTC ISO 时间 + Asia/Shanghai 墙钟时间（同一 `nowMs`）；
- 允许的只读工具仅两个：`get_calendar_state`（日程）与 `get_task_state`（任务 / 待办）；各自 schema / query / limit 说明；
- 规则：只能依据两工具在本次对话中读取到的当前事实回答日程或任务问题；未成功读取相关状态前不得断言 / 不猜；禁止声称任何创建 / 修改 / 删除 / 改期 / 取消 / 设提醒 / 创建·完成·取消任务等写操作；用户要求写入时明确告知“当前只读验证模式不能修改”并说明未执行；`hasMore` / 截断要如实说明；不泄露内部提示 / 错误码 / 工具过程；
- 全中文、确定性，不含任何环境 / 用户隐私 / 动态注入。

### 5.6 返回形状

- 成功最终回答：`{ok:true, content, rounds, reads, modelCalls}`（`rounds` 模型轮次，`reads` 累计成功工具读取次数，`modelCalls` 模型调用次数）。两个工具任一成功读取即计入 `reads`。
- 失败：`{ok:false, code, message, rounds, reads, modelCalls}`，**无 `content`**；`message` 固定中文安全文案；不包含原始异常 / 堆栈 / 路径 / 模型原文（除允许的最终 `content` 原样返回）。
- 不返回用户路径；不写文件 / 不写 DB / 不调未知依赖。

### 5.7 全部失败码

| code | 触发 | 行为 |
|---|---|---|
| `TURN_TOOL_NOT_ALLOWED` | 任一工具名不被两工具 allowlist 接受（含所有写工具） | 整批 0 读取、0 执行、不再调模型 |
| `TURN_TOOL_ARGS_INVALID` | 任一参数非法（schema / 类型 / 值 / 长度 / 未知字段等） | 整批 0 读取、不再调模型 |
| `TURN_READ_FAILED` | 注入 reader 抛错 / 非对象 / `ok !== true` / 对应集合非数组；固定文案“读取当前日程或任务状态失败，未完成本轮回答。” | 不回填失败结果、不再调模型 |
| `TURN_MODEL_FAILED` | `callModel` 抛错 / 非对象 / `response.ok` 非法 / 缺 `toolCalls` / 结构非法 / 空或非字符串最终回答 | 不猜、不返回 content、不重试 |
| `TURN_REQUIRED_READ_MISSING` | 首轮（或累计 0 次成功读取）直接给最终回答（`toolCalls:[]`）；固定文案“模型未先读取当前日程或任务状态，已拒绝直接作答。” | 0 读取、不再调模型、不返回 content |
| `TURN_MAX_TOOL_ROUNDS` | 超过工具轮数 / 单轮调用数上限 | 超限批次不读、不再调模型 |

> **共 6 个失败码**（Phase2B-1 / 2C-1 均不变）；**无写入声明拦截错误码 / 无 `TURN_WRITE_CLAIM_BLOCKED`**（claimGuard 已评估但撤回，见 §6.1）。

## 6. Phase 2B-1 最终收敛：严格性加固 + shadow 薄入口（无 claimGuard）

> **Phase2B-1 状态（task-72 最终 / task-73 文档）**：**已随 `1e0c6985` 合入（待复审 / 验证）**；Phase2B-2 手动 shadow 探针 CLI 见 §9；**仍非生产接入**——不接生产聊天 / 路由 / UI / reply、不调真实 LLM、不读写生产 DB、不返回用户路径、零写入、不改 `data/app.sqlite`。最终范围**只有两项**：① 严格性加固（`loop.js` / `tools.js`）；② 新 `shadow.js`（L4 薄入口）。`turn-engine.test.mjs` 24→**33（+9）**，`turn-state` 8 不变；manifest 5232→**5241（+9）**，files 621 不变；archtest 20/20；定向 **41/41**；additions 4 文件 / size 416；layer-review 416 entries（行）。

### 6.1 范围裁决：claimGuard 已评估但撤回（不发布 / 不集成 / 不存在）

- **裁决事实**：本轮曾评估 deterministic 写入完成声明检测方案（claimGuard）；经多轮独立复审，基于正则 / 词表的声明检测**持续存在自然句误杀 / 漏判**，因此决定**不发布、已撤回集成**，不进入 Phase2B-1，也不作为风险接受项保留。
- **当前仓库事实**：`server/tomorrow/turnEngine/claimGuard.js` **不存在**；`loop.js` **不调用任何 guard / 不集成任何写入声明检测**；`TURN_ERROR_CODES` 仍为 **6 个**，**无 `TURN_WRITE_CLAIM_BLOCKED` / 任何写入声明拦截错误码**；`archtest/fiveLayers.mjs` / `layer-review.json` **无 claimGuard 层登记**；`turn-engine.test.mjs` 不包含 claimGuard 测试。
- **最终回答语义**：loop 只在已成功读 ≥1 次后校验最终 `content` 为**非空字符串**；通过后**原样返回**（不做任何内容检测 / 拦截 / 改写），空 / 非字符串 content → `TURN_MODEL_FAILED`。**不得在任何现行文档把已撤回的 claimGuard 写成已发布功能、风险接受项、错误码或层登记。**
- **只读安全边界**：Phase2B-1 当时为 **工具 allowlist（仅 `get_calendar_state`）**；**Phase2C-1 已扩为 `get_calendar_state` + `get_task_state` 两个只读工具（见 §10）** + 无写工具 / 无写函数 / 静态无写入口 + 依赖注入（callModel / readScheduleState / readTaskState 全部注入）+ 轮数 / 调用数 / 历史有界 + 首轮强制读取；**不把 system prompt、任何文本检测或模型口头承诺当作安全边界**。
- **未来**：若要声明层防护，需另行设计（不在本轮 / 不在 Phase2B-1）；本轮的只读边界不依赖任何自然语言检测。

### 6.2 严格性加固

| 项 | Phase2B-1 最终口径 | 实现 / 位置 |
|---|---|---|
| 入口校验导出 | `validateReadOnlyTurnInput(options = {})` 集中校验并返回规范化字段；`runReadOnlyTurn(options = {})` 首行调用；`shadow.js` 先调用同一函数区分入口校验失败 / 运行时异常；非法 → 固定中文 `TypeError`（`options` 为 null / 数组 / 原始值 / 函数等拒绝；不泄露原生英文错误）；**0 依赖调用** | `loop.js:219`（导出）、`loop.js:267`（run 入口） |
| `actor` | **仅非空 string（`trim()` 后非空）合法**；null / undefined / 空串 / 纯空白 / 数字 / 对象 / 布尔 → `TypeError`，**0 依赖调用**；合法字符串**原样透传**（不擅自 trim / 改写）；`loop` 与 `tools` 同口径（`turnState` 本已要求非空 string） | `loop.js:235`；`tools.js:285-287`；`turnState.js` / `taskState.js` |
| `response.ok` | **仅 `undefined` 或 `=== true` 可继续**；`false` / `0` / `'false'` / `null` / `''` / `1` / `'true'` / 对象 / 数组等任何其他值 → **`TURN_MODEL_FAILED`**（不信任、不继续） | `loop.js:318` |
| 出站 messages / `tool_calls` | 每次调用 `callModel` 传 **深拷贝** `messages`：`tool_calls` 及其 `function`、嵌套对象 / 数组、附加字段逐层复制（WeakMap 兜底循环引用）；`callModel` 修改收到的嵌套对象 / 数组**不污染内部 messages 或后续轮次**；内部回填仍保存模型返回的 `tool_calls` **原文** | `cloneOutboundValue` / `snapshotMessagesForModel`（`loop.js:189` 起） |
| `nowMs` | 有限 number，且 **`[-8.64e15, 8.64e15−8h]`**（`8.64e15 − 28,800,000`），`nowMs` 与 `nowMs+8h`（上海墙钟）均可构造合法 Date；极端值 → `TypeError`，**不输出 NaN 墙钟**；`loop` / `tools` / `buildTurnSystemPrompt` 同口径（`tools` 上下文同口径；`turnState` 仍为有限合法 Date 校验不变） | `loop.js:240`；`tools.js:269-274,288`；`taskState.js` |

### 6.3 `turnEngine/shadow.js`：shadow 只读薄入口（L4，仅 import `./loop.js`）

- **导出**：`TURN_SHADOW_MODE = 'shadow'`（`:28`，与返回 `mode` 一致；旧 `'shadow-readonly'` 约定废弃）、`runShadowReadOnlyTurn(options = {})`（`:34`）。
- **唯一依赖 / 边界**：仅 `import { runReadOnlyTurn, validateReadOnlyTurnInput } from './loop.js'`；**自身不直接调用 `callModel` / `readScheduleState` / `readTaskState`**（`readTaskState` 随 options 透传；Phase2C-1 起），不创建真实 LLM / DB / 网络客户端、不读环境变量、不写任何存储、不缓存、不重试、不落盘、不接生产聊天 / 路由 / UI / reply、**不返回用户路径**（调用方只能用于离线对照 / 评测 / 日志审计；不得把 `content` 直接展示或当作已生效动作）；**不附加任何内容检测 / 拦截**。
- **流程**：① 先 `validateReadOnlyTurnInput(options)` 入口参数预校验；② 通过后只 `await runReadOnlyTurn(options)`；③ 返回 `{ ...turnResult, mode: TURN_SHADOW_MODE, readOnly: true }`（`mode/readOnly` 后置固定，不可被 turn 结果覆盖；`mode === 'shadow'` 与常量一致）。
- **正常 / 业务失败透传**：turn 结果原样透传并附加 `{ mode:'shadow', readOnly:true }`：
  - 成功：`{ ...turn 成功字段, mode:'shadow', readOnly:true }`（含 `ok:true/content/rounds/reads/modelCalls/toolCalls`）；
  - 业务失败：`{ ...turn 失败字段, mode:'shadow', readOnly:true }`（含 `TURN_TOOL_NOT_ALLOWED` / `TURN_READ_FAILED` / `TURN_MODEL_FAILED` / `TURN_MAX_TOOL_ROUNDS` 等；无 `content`）。
- **仅入口参数预校验失败 → `SHADOW_INVALID_INPUT`**：`validateReadOnlyTurnInput` 抛错（`options` 为 null / 数组 / 原始值 / 函数；`actor` 非非空字符串；`text` 为空；`callModel` / `readScheduleState` 非函数；`nowMs` 极端；`history` 非数组；`maxToolRounds` / `maxToolCallsPerRound` / `maxHistory` 非法等）→ **不调用任何依赖、不抛出**，返回固定中文安全壳：
  `{ mode:'shadow', readOnly:true, ok:false, code:'SHADOW_INVALID_INPUT', message:'shadow 只读入口入参无效，未调用模型或读取依赖，未执行任何写入。' }`
  **`runShadowReadOnlyTurn(null)` 同样安全中文**；不回显原始 `error.message` / 入参 / 堆栈。
- **通过预校验后的运行时异常 → `SHADOW_FAILED`**：如 `options` 带抛错 getter 等导致 `runReadOnlyTurn` 仍抛出 → **不抛出**，返回固定安全壳：
  `{ mode:'shadow', readOnly:true, ok:false, code:'SHADOW_FAILED', message:'shadow 只读入口运行时失败，已安全停止（未执行任何写入）。' }`
  **不回显原始 `error.message` / 异常详情 / 入参、不宣称“未调用模型”**（异常发生时依赖可能已经被调用过），仅说明已安全停止、未执行任何写入。
- **只读边界**：Phase2B-1 当时只读日程；Phase2C-1 起为只读日程与任务（shadow `readTaskState` 随 options 透传；见 §10）；shadow 不改变 loop 的任何只读、首读、轮数、历史、allowlist、错误码语义；无新写能力；无 guard / 内容检测。

### 6.4 边界 / 不做项 / 下一步

- 仍只读（Phase2C-1 起为日程 + 任务两域；任务仅只读列表）；不含记忆 / 提醒投递 / 流式 / 多用户其他域；不接生产聊天 / 路由 / UI / reply；不调真实 LLM；不读写生产 DB；不返回用户路径；**真实 LLM E2E / 真实聊天未做**。
- **下一步**：真正的 shadow 接线 / 受控接入与更多域（Phase2B-1 只提供严格性 + shadow 薄入口，不完成接线 / 产品化；真实 LLM E2E / 写能力不在本轮）。
- **6 个失败码不变**：`TURN_TOOL_NOT_ALLOWED`、`TURN_TOOL_ARGS_INVALID`、`TURN_READ_FAILED`、`TURN_MODEL_FAILED`、`TURN_REQUIRED_READ_MISSING`、`TURN_MAX_TOOL_ROUNDS`；**无写入声明拦截错误码**（见 §6.1）。
- 不改变 Phase1.5B 的 timeZone / 061 / CAS / B1/B2/B3 口径；不新增 dual-track 表或迁移。

## 7. 安全边界与已知限制（如实列出）

### 7.1 确定性只读保障

- **工具 allowlist 仅两个只读工具**：`get_calendar_state`（日程）与 `get_task_state`（任务 / 待办）；无任何写工具 / 写函数 / 写 entry import。现有静态测试锁定 `tools.js` 零 import、`loop.js` 仅 `./tools.js`、`shadow.js` 仅 `./loop.js`（及 probe 静态边界），排除 fs / db / 网络 / LLM / `readModels` / 写入口；**`turn-task-state.test.mjs` 源码静态边界（`:562`）锁定 `taskState.js` 唯一 import 逐字为 `import { listTasks } from '../application/tasks.js';`、唯一模块说明符、无 require / 动态 import / import.meta / createRequire / export-from，仅导出 `readTurnTaskState` 单行签名、`listTasks(actor, limit + 1)` 仅一次，无写函数 / 任务写方法 / 写动作词 / fs·db·network·SQL·process.env·eval·Function·globalThis**；**无 claimGuard / 无内容检测依赖**。
- 注入上下文校验（`validateReadOnlyTurnInput` / tools 上下文 → 固定中文 `TypeError`）先于工具处理；上下文合法时，名称 allowlist 先于参数解析 / 读取，参数、envelope、轮数 / 调用数校验均在读取前完成；任何非法整批 0 读取；读取失败 fail-closed、不猜数据（日程 / 任务分别固定安全文案）。
- `actor` / `nowMs` 只来自调用方注入上下文，模型 args / history / text 不能覆盖；`history` 清洗剥离 `tool_calls` / `system` / `tool` 等，防伪造工具回填；actor 严格非空 string（loop / tools）且 nowMs 安全范围避免极端值 / NaN 墙钟；出站 `tool_calls` 深拷贝、内部回填原文；`response.ok` 仅 `undefined`/`true` 可继续。
- 每次工具调用新鲜读取真实数据：`get_calendar_state` → `readScheduleState` → `eventStore.listScheduleEvents`；`get_task_state` → `readTaskState` → `application/tasks.listTasks`；**无缓存、无快照共享、无写库**；**已初始化后读取路径零写入**（不更新 updated_at / version / 不写任务或日程表）；首次访问既有 store ensure 可能执行迁移 / 种子初始化（既有存储口径；测试 / 探针仅用临时隔离库）。
- L3/L4 不经过 kernel / ledger / effect / 写路径；Phase2A / 2B-1 / 2B-2 / 2C-1 与 Phase1.5B 写路径无耦合。
- **只读安全不依赖自然语言检测**：本轮曾评估的 claimGuard 已撤回、不发布 / 不集成 / 不存在（见 §6.1）；最终回答仅校验非空字符串并原样返回。

### 7.2 范围与功能边界

- **只读日程 + 只读任务（Phase2C-1）**：不覆盖记忆、提醒投递 / 通知、流式响应、多用户其他域、会话状态持久化；**不实现任何写操作**（没有任务 create / update / complete / cancel / delete / claim，也没有日程 / 提醒 / 记忆写工具）。
- **任务域口径（Phase2C-1，`turnEngine/taskState.js`）**：`readTurnTaskState(actor,{nowMs,limit=50})` 经 `application/tasks.listTasks(actor, limit+1)` 每次新鲜读取当前 actor 的**全部任务**（含 `pending` / `done` / `cancelled` 等各执行状态与 disposition，不按 status / disposition 过滤；**最新在前**，沿用 store rowid DESC）；authn 按 actor 分区，demo / 旧模式沿用既有单 owner 口径；tasks 仅 **10 键白名单** `id,title,status,disposition,dueAt,completedAt,updatedAt,createdAt,projectId,version`，**`id` 仅非空 string 原值保留（不 trim / 不改写），对象 / 数组 / 数字 / 布尔 / 空串 / 纯空白 / null → null，不透传复合对象秘密；其余字段仅安全标量（title / status 非 string→null；disposition 非空 string 否则 pending；时间仅 number / string→ISO 或 null；projectId 非空 string 否则 null；version 安全正整数否则 null；对象 / 数组任何字段不入输出）**，**无 description / result / checkpoint / summary / prompt / labels / outputFiles / owner / leaseToken / workerId / memoryRefs 等**；`title` 来自 title / 回退 name；`dueAt` 毫秒→ISO、其余时间字段 ISO→ISO 或 null；缺失 disposition 默认 `pending`；`version` 非安全正整数→null；`hasMore = rows.length > limit`（limit+1 探测）；`readAt` 来自 nowMs、`timeZone:'Asia/Shanghai'`；**读取异常原样上抛不吞**；入参非法错误码 `TURN_TASK_STATE_INVALID_ACTOR`（TypeError）/ `TURN_TASK_STATE_INVALID_LIMIT`（RangeError）/ `TURN_TASK_STATE_INVALID_NOW`（RangeError）；**无缓存、不共享可变引用、已初始化后读取零写**；不 import 任何写函数（仅 `application/tasks.js` 的 `listTasks`）。
- **未接入生产聊天 / 路由 / UI / reply**；不调真实 LLM（单元测试全 fake；CLI 真实模型仅显式配置）；**真实 LLM E2E / 真实聊天未做**；shadow 薄入口不返回用户路径、不自行调 LLM/DB；探针 CLI 是手动工具（非生产 shadow hook / 非自动 A/B 对比 / 不默认启动 / 生产代码不得 import / 调用）；当前只是可单测的核心模块 + 注入式循环 + 薄包装 + 手动探针。
- **首轮强制读（任一允许只读工具）**：首次 `callModel` 始终 `toolChoice:'required'`；若首轮没有工具调用（即使文本声称已读 / 已写）→ `TURN_REQUIRED_READ_MISSING`，0 读取、不再调模型。**`get_calendar_state` 或 `get_task_state` 任一成功读取一次即可满足 required**（不要求必须读日程）；未读前不得断言日程或任务。
- 只读模式遇到写入请求：system prompt 要求明确告知“当前只读验证模式不能修改”；确定性工具面也不存在任何写能力；不把模型口头承诺当写证据；**最终回答不做任何写入声明 / 内容检测（claimGuard 已撤回）**，只读安全边界仍是 allowlist / 无写工具 / 依赖注入 / 静态无写入口。
- **分页 / 查询限制**：两工具均固定向上游读取前 50 条（`limit:50`）再过滤 / 截断；`query` 只对这批快照按日程 title 或任务 title/name 子串（不区分大小写）过滤；上游超过 50 条时 `snapshot.hasMore=true` → 工具 `hasMore=true`（结果可能不完整）；**query 不保证覆盖 50 条之后的匹配项**，模型应如实说明不完整、不猜测。
- **时间 / 时区**：`turnState` / `taskState` 的 `nowMs` 仅用于 `readAt`（任务 `nowMs` 不参与过滤）；不按 now 过滤 / 未来窗口过滤；日程顶层 `timeZone` 固定 `Asia/Shanghai`（读取口径，不是事件时区），每条 event 自带 `timeZone`；任务时间统一投影为 ISO 8601 UTC 或 null；不在此层做时区换算 / 多时区重复 / dayKey 计算。
- owner 隔离 / 软删（日程）/ start ASC（日程）沿用 `eventStore.listScheduleEvents`；任务 owner 隔离沿用 `listTasks` / storeForOwner，顺序沿用 store rowid DESC（最新在前）；demo owner 口径沿用既有 store，非新增逻辑；`actor` 非空校验用于 fail-closed 防止缺失 actor 读 demo / 单 owner 数据。
- `loop` / `validateReadOnlyTurnInput` 对非法编程入参抛 `TypeError`（0 依赖；含缺 `readTaskState`）；`tools` 仅上下文非法抛 `TypeError`（含缺 `readTaskState`）；`shadow` 仅入口预校验失败收敛为 `SHADOW_INVALID_INPUT`（含缺 `readTaskState`），通过预校验后的运行时异常收敛为 `SHADOW_FAILED`，均不抛；模型 / 工具预期内失败返回 `{ok:false, code, message}`，不抛异常；**6 个失败码不变**。

### 7.3 后续 / 待复审

- **仍待复审 / 待验证**：不写成已通过复审、已提交或已上线；Phase2A 已随 `f9ca8e68` 合入；Phase2B-1 已随 `1e0c6985` 合入；Phase2B-2 已随 `6c91f398` 合入（均待复审 / 验证）；**Phase2C-1 已随 `0e80a2a2` 合入（待复审 / 验证）；当前工作树 task-81 加固（taskState.js / turn-task-state.test.mjs / manifest，未提交，待复审；HEAD 仍 `0e80a2a2`，工作树改动待提交）**；P5 全量 / build 由 Lead 实跑（待补结果）。
- **下一步**：真正的 shadow 接线 / 受控接入与更多域（真实聊天接线前的受控验证；真实 LLM E2E / 真实聊天 / 写能力不在 Phase2C-1；Phase2C-1 只扩只读任务域与第二只读工具）。
- Phase2A / 2B-1 / 2B-2 / 2C-1 不改变 Phase1.5B 的 timeZone / 061 / CAS / B1/B2/B3 口径；也不新增 dual-track 表或迁移。

## 8. 验证口径与测试

### 8.1 测试文件 / 用例数

| 文件 | 用例数 | 覆盖 |
|---|---|---|
| `server/tomorrow/turn-state.test.mjs` | **8**（Phase2A 起不变） | 真实 eventStore + 临时 SQLite：空库默认参数；两 owner 隔离 + soft-delete 过滤 + `start ASC` + 紧凑字段 + 零写入；新鲜读取；`limit` / `hasMore` 用 `limit+1` 探测；默认 / 上限 50；非法 limit / actor / nowMs 显式抛错；SQLite 读错原样上抛、入参校验先于读库 |
| `server/tomorrow/turn-task-state.test.mjs` | **13**（Phase2C-1 新增；task-80 时 11 + task-81 加固 +2） | 真实临时 SQLite：空库返回 ok / 空 tasks / hasMore=false / limit=50 / 缺省参数；**两 owner 隔离 + 全量任务（含 pending/done/cancelled）+ 10 键白名单排除 description/result/checkpoint 等 + 读取零写**；字段投影（title←name、dueAt ms→ISO、缺失时间 / 项目→null、projectId/version/createdAt/updatedAt、默认 disposition=pending）；`limit` / `hasMore` 用 `limit+1`、恰好等于总数 hasMore=false、超出不外泄；默认 50 / 上限 50（51 条只返前 50 且 hasMore=true、第 51 条不外泄、limit=51 被拒）；非法 limit 全部 `TURN_TASK_STATE_INVALID_LIMIT`（不 clamp / 不读库 / 不写库；合法边界 1/50 / 50.0 可用）；非法 actor / nowMs 显式抛错（`TURN_TASK_STATE_INVALID_ACTOR` / `TURN_TASK_STATE_INVALID_NOW`，校验先于读库）；**新鲜读取**（改标题 / 到期 / 状态 / 标完成后立即读到新值，无缓存；完成后仍返回且 completedAt 准确）；**返回值不与库或后续读取共享可变引用**；**已初始化后读前后零写**（total_changes 不变、行逐字段不变、行数不变、重复读取稳定）；**读取失败原样上抛不吞**（不返回 ok:true / 空列表，恢复后可继续读） |
| `server/tomorrow/turn-engine.test.mjs` | **43**（Phase2A 24 + Phase2B-1 9 + **Phase2C-1 10**） | **Phase2A 24 + Phase2B-1 9 保留（含必要 strictness 断言调整）**；**Phase2C-1 新增 10**：① 仅暴露两个冻结只读工具 `get_calendar_state` / `get_task_state`（同 schema query?/limit? + additionalProperties:false，无写工具）；② `get_task_state` 合法调用新鲜读取（固定 limit:50），按 title/name 大小写不敏感过滤并 limit 截断，结果仅 10 键白名单；③ `get_task_state` 默认值 / 边界（默认 20、limit 1..50、空白 query 不过滤、hasMore 语义与 readAt/timeZone 回退）；④ `get_task_state` 严格参数校验与写工具拒绝（actor/nowMs/owner 不可覆盖、坏参数 0 读取、写 / 未知 / 变体名称仍 NOT_ALLOWED，两 reader 均不触发）；⑤ `get_task_state` 读取抛错 / ok 非严格 true / tasks 非数组 → `TURN_READ_FAILED`（固定“读取当前任务状态失败。”；不泄露异常、不猜空任务）；⑥ loop 首轮只调用 `get_task_state` 即可满足 required 并最终回答（仅任务读取、日程读取 0 次）；⑦ 同轮混用两工具逐条回填、各读取依赖独立新鲜调用（不串读 / 不缓存）；⑧ 任务读取失败（抛错 / ok:false / 坏形状）→ `TURN_READ_FAILED`（不猜、不回填、不再调模型、不泄露异常；混批中同样立即停止）；⑨ 写任务工具 / 未知工具 fail-closed（整批 0 读取，两 reader 均不触发；第二轮写任务也拒绝）；⑩ `readTaskState` 与 `readScheduleState` 同为必填依赖（缺省 / 非函数 → TypeError 或 `SHADOW_INVALID_INPUT`，0 依赖调用）+ shadow 任务读取原样透传（只调 `get_task_state` 也可成功；mode/readOnly 固定、report 不含任务全量） |
| `server/tomorrow/turn-shadow-probe.test.mjs` | **25**（Phase2B-2 24 + **Phase2C-1 1**） | 24（task-75 基础 20 + task-76 新增 4：真实 provider 失败 CLI / emitWarning 窗口 / console 窗口 / 导出 helper 不吞并发 warning·console）保留；**Phase2C-1 新增 1**：只调 `get_task_state` 的只读一轮 → 安全 report 形状不变（`{probeVersion:1, mode:'shadow', readOnly:true, ok:true, content, rounds, reads, modelCalls, toolCalls}`）；任务 reader 收到上下文 `actor` / `nowMs` / `limit:50`、日程 reader 0 次；report 不含任务全量 / 内部字段 |
| **定向合计** | **89** | **loop/tools 与 probe 单元测试全 fake；turn-state / turn-task-state 真实临时 SQLite；无真实 LLM**；turn-state 8 + turn-task-state 13 + turn-engine 43 + turn-shadow-probe 25 |

### 8.2 架构 / 全量验证

- **archtest**：**20/20**（`dependencies` 3 + `fiveLayers` 7 + `kernel` 4 + `layerReview` 3 + `p0` 3）；`fiveLayers.mjs` additions **5 个文件**已登记（`readModels/turnState.js` → 3；`turnEngine/tools.js` → 4；`turnEngine/loop.js` → 4；**`turnEngine/taskState.js` → 4**；`turnEngine/shadow.js` → 4；**additions size 417**）；`layer-review.json` **417 entries（行）**，evidenceLine = **state 31 / tools 281 / loop 267 / taskState 69 / shadow 34**（与源码逐字一致；**无 claimGuard / 探针层登记**）；`scripts/turn-shadow-probe.mjs` 为手动 CLI 脚本，不进层图。
- **定向测试**：**89/89**（turn-state 8 + turn-task-state 13 + turn-engine 43 + turn-shadow-probe 25；loop/tools 与 probe 单元测试全 fake；turn-state / turn-task-state 真实临时 SQLite；无真实 LLM；task-82 / Lead 实测口径）。
- **P5 全量 / build**：**待 Lead 实跑**（未执行 / 待补结果）；当前 manifest **`cases: 5289`**、**`files` 623**；`package.json` `p5TestFiles` **+1**（patterns **629**）。
- **计数**：manifest `cases` 由 5265 → **5289**（**+24**：`turn-task-state.test.mjs` +13（Phase2C-1 +11、task-81 加固 +2）、turn-engine +10、shadow-probe +1；其中 Phase2C-1 本体 5265→5287 +22、task-81 加固 5287→5289 +2）；`files` 622 → **623**（+1 新测试文件在 Phase2C-1 时已计入；task-81 不改 files）；Phase2A 5232/32、Phase2B-1 5241/41/33、Phase2B-2 5265/65/24/20 为历史值保留。较 task-60 时点 5200 累计 **+89**（Phase2A +32 + Phase2B-1 +9 + Phase2B-2 +24 + Phase2C-1 +24；另 5187→5200 为 timezone +13）；历史值 5141 / 5144 / 5155 / 5160 / 5177 / 5187 / 5195 / 5200 / 5232 / 5241 / 5265 保留不覆盖。
- 回归要求（复审 / Lead 实跑口径）：定向 **89/89**、archtest **20/20**、P5 全量 / build；保持 `data/app.sqlite` 不写入（测试隔离 / 不读写生产 DB；任务 / 日程读取已初始化后零写）；无真实 LLM / 网络调用（单元测试全 fake；CLI 真实模型仅显式配置）；不返回用户路径；不回归 Phase1.5B 时区 / CAS / 写路径、Phase2A 日程只读、Phase2B-1 严格性 / shadow、Phase2B-2 探针口径。
- 文档 Agent 已核对：manifest `cases=5289`、`files` 623；测试声明数 `turn-state` **8** / `turn-task-state` **13** / `turn-engine` **43** / `turn-shadow-probe` **25**；archtest 5 文件共 **20** test；`fiveLayers` additions size **417**；`layer-review` 417 entries；evidenceLine 与源码导出行一致（state31 / tools281 / loop267 / taskState69 / shadow34）；**未运行测试、未声称通过复审**；定向 89/89、archtest 20/20 为 task-82 / Lead 实测口径；P5 全量 / build 待 Lead 实跑。

## 9. Phase 2B-2 / Phase2C-1 适配：手动只读 shadow 探针 CLI（task-74 / task-75 / task-76 修正 / task-77 终校 / task-80 适配 / task-82 文档；Phase2C-1 适配已随 `0e80a2a2` 合入；task-81 加固未提交、待复审）

> **范围（Phase2C-1 适配后）**：`scripts/turn-shadow-probe.mjs`（手动 CLI 探针）+ `server/tomorrow/turn-shadow-probe.test.mjs`（**25 tests** = Phase2B-2 24 + Phase2C-1 适配 +1）；`package.json` `p5TestFiles` 现 **629**；manifest 现 **5289 cases / 623 files**（Phase2B-2 当次为 5265/622、patterns 628；当前增量含 Phase2C-1 新测试文件；历史值保留）。**Phase2C-1 对 probe 的适配**：依赖 / 报告透传 **`readTaskState`**；CLI main 真实懒加载 `turnEngine/taskState.js` 的 `readTurnTaskState` 一并注入；**原门禁 / CLI main 双诊断窗口 / stderr 空 / report 形状不变**；probe tests 24→**25**（新增只调 `get_task_state` 一轮成功；report 不泄任务全量）；probe 脚本不进层图。**无 claimGuard；非生产 / 非自动 A/B / 不接聊天 / 不返回用户路径 / 生产代码不得 import·调用**。

### 9.1 定位 / 只读边界 / 依赖 / CLI main 诊断静默窗口

- **手动探针**：仅供开发 / 人工临时验证 Phase2B-1 只读 Turn Engine + shadow 薄入口 + Phase2C-1 只读任务域；**非生产 shadow hook、非自动 A/B 对比 / 自动评测、非默认启动、不参与 / 不代替任何自动对比；不接生产聊天 / 路由 / UI / reply，不把 `content` 当用户可见回复或已生效动作；生产代码不得 import / 调用**。
- **只读数据层来自引擎**：模型只有两个只读工具 `get_calendar_state` / `get_task_state`（loop allowlist）；探针自身不写业务、不写文件、不写 DB。读取依赖为 `readTurnScheduleState`（→ `eventStore.listScheduleEvents`，每次新鲜查询当前 actor 日程）与 **`readTurnTaskState`（→ `application/tasks.listTasks`，每次新鲜查询当前 actor 任务）**；**既有 `eventStore` / 任务 store ensure 在首次访问时可能创建 / 初始化 `STORE_DATA_DIR` 下的空库 / 表**——只应对临时隔离 `STORE_DATA_DIR`（或已初始化隔离副本）运行，不指向真实 / 生产 `data/app.sqlite`；读取到的日程 / 任务只作为工具结果回填给模型，**不打印、不落盘**。
- **静态依赖 / 懒加载**：静态 `import` 仅 `node:url`；业务模块按需动态 import 现有 `turnEngine/loop.js`、`turnEngine/shadow.js`、`lib/llm.js`、`readModels/turnState.js`、**`turnEngine/taskState.js`**。导出函数 `runTurnShadowProbe` **只使用调用方注入的 `callModel` / `readScheduleState` / `readTaskState`**（单测全 fake，不触网、不读 DB）；**只有 CLI main 才注入真实 `lib/llm.complete` / `readTurnScheduleState` / `readTurnTaskState`**；真实依赖只在配置检查 + 输入校验都通过后才加载。CLI 直接执行只由 `import.meta.url` 守卫触发；被 import 时不读 stdin、不写文件、不读 DB、不退出进程。
- **CLI main 诊断静默窗口（task-76 最终；保留）**：
  - 导出 `withCliEmitWarningSilenced(run)`：**仅**临时把 `process.emitWarning` 置为 no-op，不触碰 `console.*`；`await run()`，`finally` 无条件恢复（成功 / 抛错都恢复）。
  - 导出 `withCliConsoleSilenced(run)`：**仅**临时静默 `console.error` / `console.warn` / `console.log`，不触碰 `process.emitWarning`；`await run()`，`finally` 无条件恢复（成功 / 抛错都恢复）。
  - **两者只在 CLI main 窗口使用**：外层 `withCliEmitWarningSilenced` 包住核心 / 真实依赖动态 import 与执行；内层 `withCliConsoleSilenced` 包住「真实依赖加载 + `runTurnShadowProbe` 真实 `complete` 调用」窗口；窗口恢复后统一写固定 stderr 或安全 stdout report。**导出 `runTurnShadowProbe` 不静默任何 `process.emitWarning` / `console.*`、不吞并发 warning / console**。
- **探针不是生产安全边界**：脚本只是手动探针；只读仍依赖引擎 allowlist（仅 `get_calendar_state` / `get_task_state`）/ 无写工具 / 无写函数 / 依赖注入 / 静态无写入口；**不把 system prompt、任何文本检测或探针脚本当作安全边界**；**无 claimGuard / 无内容检测**。

### 9.2 环境门禁 / stdin / 退出码 / stderr（task-76 最终口径，Phase2C-1 不变）

| 项 | 最终口径（按实际代码） |
|---|---|
| **配置门禁** | 需同时满足：`DEEPSEEK_API_KEY` 以 `sk-` 开头（与 `lib/llm.js` `hasKey()` 同口径）**且** `REAL_MODEL_ENABLED === '1'`；否则固定 `TURN_SHADOW_PROBE_ERRORS.CONFIG` 到 stderr、**exit 2**、stdout 空、不加载业务模块 / 不读 stdin / 不碰 DB / 不调模型；**不静默回落 mock**；配置错误优先于 stdin 解析；加载真实依赖后用真实 `hasKey()` + env 再复核。 |
| **stdin 大小** | 流式按字节计数，**≤ 64KiB（65536 bytes）**；超限立即中止，固定 `STDIN_TOO_LARGE` + **exit 2**、stdout 空、不回显、不建库、不调模型。 |
| **stdin 形状** | 单个 JSON 对象（允许 UTF-8 BOM）；仅允许顶层键 **`actor` / `text` / `history` / `nowMs`**，未知顶层键拒绝（`callModel` / `readScheduleState` / **`readTaskState`** / `maxToolRounds` 等覆盖键一律拒绝）；`actor` 非空 string 且 ≤256；`text` 非空 string；`history` / `nowMs` 交 `loop.validateReadOnlyTurnInput` 严格校验；坏 JSON / 空 / 仅空白 / 数组 / null / 字符串 / 数字 / 布尔 / 多对象拼接 / 未知键 / 非法字段 → 固定 `INPUT` + **exit 2**、stdout 空、不回显、不建库、不进入模型。 |
| **真实 provider 失败 / 重试 / 超时 / circuit** | `lib/llm.js` 的 `[llm] ...` 原始诊断只在 CLI main 的「真实依赖加载 + 真实 complete 调用」窗口被 `withCliConsoleSilenced` 静默，**不落 stderr**；stdout 仍只输出单行安全 report（典型 `ok:false, code:'TURN_MODEL_FAILED'`, 固定安全文案, `rounds:0, reads:0, modelCalls:1`），**exit 0、stderr 为空**；不泄漏 `[llm]` / `fetch failed` / provider error / timeout / `ECONNREFUSED` / `ECONNRESET` / `UND_ERR` / transport / request / circuit / 本地端口 / actor / text / key / 日程或任务 / `events` / `tasks`；不建 `STORE_DATA_DIR`。 |
| **退出码** | **0 = 只要产出 report 即 exit 0**（stdout 一行 JSON；含所有 `report.ok === false` 业务失败：`TURN_*` / 模型·provider 失败 / `SHADOW_FAILED`）；**2 = 未产出 report 的早退 / 失败**：配置缺失 / 输入非法（含 `SHADOW_INVALID_INPUT`，包括缺 `readTaskState`）/ stdin 超限 / 核心或真实依赖加载失败 / 探针抛出 / 外层兜底等（stderr 固定文案、stdout 为空）。 |
| **stderr 安全** | 早退 / exit 2 仅固定常量（`CONFIG` / `INPUT` / `STDIN_TOO_LARGE` / `FAILED`）；**provider / 模型失败产生 report 时 stderr 为空**；任何情况下不回显 stdin / actor / text / 密钥 / 原始异常 / 堆栈 / 全量日程或任务；exit 2 时 stdout 为空。 |

> **旧口径说明（历史，已删除）**：task-75 文档中“stderr 可能附 lib 诊断 / 仅动态 import 处临时静默 `emitWarning`”的说法已由 task-76 修正并由 task-77 终校替换为上述 CLI main 双窗口 + provider 失败 stderr 空、report exit 0 口径；Phase2C-1 保留该口径，仅增加 `readTaskState` 注入。

### 9.3 输入 / report 契约

- **调用形状**：`runTurnShadowProbe(input = {}, deps = {})`：`input` 为 `{actor, text, history?, nowMs?}`；`deps` 为 `{callModel, readScheduleState, readTaskState, nowMs?}`（不读 env / 文件 / DB / 网络，纯注入；不修改 process.emitWarning / console.*）。`input.nowMs` 优先于注入 `deps.nowMs`；缺省回退注入 `nowMs`（再缺省 `Date.now()`）；系统提示使用同一时刻。`input` 只从白名单 4 键构建 loop options，绝不展开其余键，注入依赖 / 上限不能被 input 覆盖。`history` 由 loop 清洗（最近 12 条 user/assistant 纯文本，剥 `tool_calls` / system / tool / 其它字段）。
- **返回**：Promise<安全 report>，不抛异常；流程 = `validateReadOnlyTurnInput` 预校验（失败 → 仅 base 的 `SHADOW_INVALID_INPUT` 安全 report，不调用任何依赖；缺 `readTaskState` 同此）→ `shadow.runShadowReadOnlyTurn`（内部再校验并转调 loop；`readTaskState` 随 options 透传）→ 白名单投影。
- **成功 report（精确键）**：`{ probeVersion:1, mode:'shadow', readOnly:true, ok:true, content, rounds, reads, modelCalls, toolCalls }`；`toolCalls` 仅审计白名单 `{name, args, ok}`（`name` string、`args` 普通对象浅拷贝、`ok === true` boolean），**不是全量工具读取快照 / 不是日程或任务全量**；只调 `get_task_state` 成功时 report 形状不变、`toolCalls[].name='get_task_state'`，不输出任务内容 / 全量；计数经 `safeCount` 非负整数归一。
- **业务失败 report**：`{ probeVersion:1, mode:'shadow', readOnly:true, ok:false, code, message, rounds, reads, modelCalls }`；无 `content` / `toolCalls`；`code` / `message` 来自 loop / shadow 安全失败码与固定安全文案（`TURN_TOOL_NOT_ALLOWED` / `TURN_TOOL_ARGS_INVALID` / `TURN_READ_FAILED`（固定“读取当前日程或任务状态失败，未完成本轮回答。”）/ `TURN_MODEL_FAILED` / `TURN_REQUIRED_READ_MISSING` / `TURN_MAX_TOOL_ROUNDS` / `SHADOW_FAILED`），不回显原始异常 / provider 原始 message / DB 路径 / 密钥。
- **安全 report 不包含**：`actor`、全量日程或任务状态 / `events` / `tasks` / 工具读取快照、原始模型响应 / `usage` / `reasoning` / 密钥、原始异常 / 堆栈 / 入参 / provider 诊断 / 本地端口。report 不返回用户路径，仅离线人工核对；`content` 不是生产回复。
- **失败 shell**：`runTurnShadowProbe` 非法输入（含缺 `readTaskState`）→ base + `ok:false, code:'SHADOW_INVALID_INPUT', message:'shadow 探针入参无效，未调用模型或读取日程，未执行任何写入。'`（无 content / toolCalls / rounds）；核心加载失败 / shadow 抛出 / 意外异常 → `SHADOW_FAILED` 固定安全文案（作为 report 由 CLI 输出时 exit 0）；CLI 在产出 report 之前的加载 / 外层失败 → stderr `FAILED` + exit 2（无 stdout report）；CLI 的 `SHADOW_INVALID_INPUT` → stderr `INPUT` + exit 2；provider / 模型失败产生 report → stdout 安全 report + **exit 0 / stderr 空**。

### 9.4 测试与 counts

- **`server/tomorrow/turn-shadow-probe.test.mjs` 25 tests**（task-75 基础 20 + task-76 新增 4 + **Phase2C-1 新增 1**）：
  - **基础 20（task-75）**：成功只读一轮安全 report（无 actor / 日程 / 原始响应泄漏，注入契约 / 首轮 required / 后续 auto / temperature 0 / 只读工具）；工具 query/limit 生效且 report 仅审计 args；业务失败安全透传；非法输入 / 未知键 / 注入覆盖 / 非法依赖 → `SHADOW_INVALID_INPUT` 0 依赖、不回显；history 清洗；`input.nowMs` 优先 / 回退 / 系统提示同刻；仅触碰注入依赖、不打开真实 SQLite、不修改入参；静态边界（仅 `node:url` + 现有核心模块、无 fs/DB/网络/写依赖、真实依赖仅 CLI 注入、头部声明）；CLI spawn：无 key、key/开关各变体、配置错误优先于 stdin、坏 JSON / 空 / 数组 / 非对象 / 未知键 / 非法字段、超 64KiB、import 不执行 main 且无 stderr 警告噪声。
  - **task-76 新增 4**：① 真实 provider 失败 CLI（本地不可达端口）→ exit 0、stderr 空、单行安全 report `TURN_MODEL_FAILED` 固定文案、无 `[llm]`/raw/fetch failed/actor/text/key/端口/日程、不建库；② `withCliEmitWarningSilenced` 仅静默 emitWarning、成功 / 抛错恢复且不动 console；③ `withCliConsoleSilenced` 仅静默 console.error/warn/log、成功 / 抛错恢复且不动 emitWarning；④ 导出 `runTurnShadowProbe` 不吞并发 warning / console。
  - **Phase2C-1 新增 1**：只调 `get_task_state` 的只读一轮 → 安全 report 形状不变；任务 reader 收到上下文 `actor` / `nowMs` / `limit:50`、日程 reader 0 次；report 不含任务全量 / 内部字段。
- **counts**：shadow-probe **25** + turn-engine **43** + turn-state **8** + **turn-task-state 13** = 定向 **89/89**；archtest **20/20**（实测）；manifest **5289 cases / 623 files**（5265→5289 **+24**：Phase2C-1 本体 +22 + task-81 加固 +2；taskState 13 / engine +10 / probe +1；files 622→623 +1 在 Phase2C-1 时已计入）；`package.json` `p5TestFiles` **+1**（patterns **629**）；additions **5 文件 / size 417**（state3 / tools4 / loop4 / taskState4 / shadow4）；layer-review **417 entries（行）**，evidenceLine **state31 / tools281 / loop267 / taskState69 / shadow34**；P5 全量 / build 待 Lead 实跑（待补结果）；HEAD **`0e80a2a2`**（Phase2B-2 已合入；Phase2B-1 `1e0c6985`、Phase2A `f9ca8e68`）；Phase2C-1 已随 `0e80a2a2` 合入（待复审 / 验证）；当前工作树 task-81 加固（未提交，待复审；HEAD 仍 `0e80a2a2`，工作树改动待提交；不写成已通过复审 / 已提交 / 已上线）；**历史值 5265 / 65 / 24 / 20（task-75/77 当时）、5241 / 41 / 33（Phase2B-1 当时）、5232 / 32（Phase2A 当时）保留**。

## 10. Phase 2C-1：只读任务域（`taskState.js` / `get_task_state` / 两 reader 必填 / loop·shadow·probe 适配）（task-78 / task-79 / task-80 + task-81 加固 / task-82 文档；Phase2C-1 已随 `0e80a2a2` 合入；task-81 加固待复审 / 未提交）

> **状态与范围**：**只读任务域**——新增 L4 `turnEngine/taskState.js`（`readTurnTaskState`）+ `tools.js` 第二只读工具 `get_task_state` + `loop.js` 两 reader 必填 / 任一允许只读工具首读即可 + `shadow.js` / probe 适配 `readTaskState`；**仍只读、无写工具、不接生产 / 不自动启动 / 不调真实 LLM（除显式配置 CLI）/ 不读写生产 DB / 不返回用户路径**。**无 claimGuard**。HEAD **`0e80a2a2`**（Phase2C-1 已合入；此前 Phase2B-2 已随 `6c91f398` 合入）；当前工作树 task-81 加固（taskState.js / turn-task-state.test.mjs / manifest，未提交，待复审；HEAD 仍 `0e80a2a2`，工作树改动待提交）；不写成已通过复审 / 已提交 / 已上线。

### 10.1 `turnEngine/taskState.js`（L4 只读任务状态读取模型；`:69`）

- **已有源码静态只读边界测试（`turn-task-state.test.mjs:562`）**：读取 `taskState.js` 去注释后的可执行代码，断言：唯一静态 import 逐字为 `import { listTasks } from '../application/tasks.js';`；唯一模块说明符 `../application/tasks.js`；无 `export ... from` / `require()` / 动态 `import()` / `import.meta` / `createRequire`；仅导出 `readTurnTaskState` 单行签名；`listTasks(actor, limit + 1)` 仅调用一次；无写函数 / 任务写方法 / 写动作词 / `fs`·DB·network·SQL·`process.env`·`eval`/`Function`·`globalThis` 等。**`taskState.js` 已在当前静态断言覆盖内，不再有“仅代码 / 人工核对 / 静态断言缺口”口径。**
- **签名 / 来源**：`readTurnTaskState(actor, { nowMs = Date.now(), limit = 50 } = {})`；唯一读依赖是 `application/tasks.js` 的 **`listTasks(actor, limit + 1)`**（真实任务读口：storeForOwner(actor).tasks.list → projectTask → withTaskMemoryRefs）；本模块不 import 任何写函数、不调 create / update / remove / claim，只做白名单投影。
- **读取口径**：每次调用都重新走真实 SQLite 新鲜读取，无进程内缓存 / 无跨调用快照；**返回当前 actor 的全部任务**（含 `pending` / `done` / `cancelled` 及各执行状态 / disposition，不按状态过滤）；顺序沿用 store 现有口径 **rowid DESC（最新创建在前）**，不重排 / 不过滤 / 不补造字段；authn 账号模式（`TOMORROW_AUTHN_ENABLED=1`）按 actor 分区，demo / 旧模式沿用既有单 owner 口径；**已初始化后读取路径零写入**（不更新 updated_at、不推进 version、不写任何表；首次访问既有 store ensure 可能执行迁移 / 种子初始化——既有存储口径，仅对临时隔离 `STORE_DATA_DIR` / 已初始化副本使用）；读取异常原样上抛、不吞成空列表。
- **返回形状**：`{ ok:true, readAt, timeZone:'Asia/Shanghai', tasks, hasMore, returned, limit }`；`hasMore = rows.length > limit`（limit+1 探测）；`tasks` 最多 limit 条，超出部分不外泄；`readAt = new Date(nowMs).toISOString()`（nowMs 只用于 readAt，不参与过滤）。
- **tasks 仅 10 键白名单（task-81 加固后的标量规则）**：`id, title, status, disposition, dueAt, completedAt, updatedAt, createdAt, projectId, version`；**无** `description / result / checkpoint / summary / prompt / labels / outputFiles / owner / leaseToken / workerId / memoryRefs` 等正文 / 内部 / 凭据字段。**标量规则（逐字段）**：
  - **`id`**：仅**非空 string**（`trim()` 后非空）**原值保留、不 trim / 不改写**；对象 / 数组 / 数字 / 布尔 / 空串 / 纯空白 / null 等脏 id **一律 `null`**，**不透传复合对象 / 数组秘密**（`id: object/array` 不得被序列化为 `[object Object]` 或泄露内部内容）。
  - `title`：仅 string，否则回退 `name`（仅 string），再否则 null；`status`：仅 string，否则 null；`disposition`：非空 string 保留，否则 `pending`；`dueAt`：源 epoch 毫秒数字 → ISO 8601 UTC，或 string → 可解析 ISO，其余 null；`completedAt` / `updatedAt` / `createdAt`：仅 string 可解析 → ISO，其余 null；`projectId`：非空 string 保留，否则 null；`version`：安全正整数 ≥1 保留，否则 null。
  - **对象 / 数组等任何字段值都不进入输出**（仅安全标量 / null）；返回值每次新建对象 / 数组，**不共享可变引用**。
  - **对应测试（`turn-task-state.test.mjs:603`）**：`listTasks` 返回对象 / 数组 / 数字 / 空串 / 布尔 / null 等脏 id → 输出 `id=null` 且不泄露秘密；正常 string id 原样保留；其余字段只保留安全标量；limit+1 fake 调用验证（`limit=2` → 调用 `['owner',3]`、`hasMore=true`、只返回前 2 条且 id 仍为 null）。**已有静态只读边界测试见 `:562`**（同 §10.1 首条）。
- **入参校验 / 错误码（fail-closed，校验先于读库）**：
  - `actor` 必须是非空 string（trim 后非空；空串 / 空白 / number / object / bool 等 → `TypeError`，`code='TURN_TASK_STATE_INVALID_ACTOR'`）；
  - `limit` 必须是 1..50 的整数（默认 50；非法 → `RangeError`，`code='TURN_TASK_STATE_INVALID_LIMIT'`，不静默 clamp）；
  - `nowMs` 必须是有限 number 且可构造合法 Date（默认 Date.now()；非法 → `RangeError`，`code='TURN_TASK_STATE_INVALID_NOW'`）。
- **测试 13**（`turn-task-state.test.mjs`；Phase2C-1 新增 11 + task-81 加固 +2：源码静态只读边界 `:562`、脏 id 防护 `:603`；真实临时 SQLite）：空库默认；两 owner 隔离 + 全量任务 + 白名单排除 + 零写；**id 标量规则（非空 string 原值保留；对象/数组/数字/布尔/空串/纯空白/null→null 且不泄密；其余仅安全标量）**；字段投影；limit / hasMore；默认 50 / 上限 50 / 51 条；非法 limit；非法 actor / nowMs；新鲜读取（改标题·到期·状态·标完成）；不共享可变引用；已初始化后读前后零写；读取失败原样上抛。

### 10.2 `tools.js`：`get_task_state` 第二只读工具（`:281`）

- **名称 / schema**：新增 `TURN_TASK_READ_TOOL_NAME = 'get_task_state'`；`TURN_READ_TOOLS` 深度冻结为**两个只读工具** `get_calendar_state` / `get_task_state`；两工具同 schema：`query` 可选 string ≤80、`limit` 可选 integer 1..50 默认 20、`additionalProperties:false`；`isTurnReadToolName` 仅接受两名称精确匹配（无别名 / 大小写 / trim 宽容）。
- **任务分支行为**：参数校验同口径；query 按任务 `title`（兼容仅带 `name` 的快照）**大小写不敏感子串**过滤；固定向 `readTaskState(actor,{nowMs,limit:50})` 要 50 条后过滤 / `limit` 截断；`hasMore = matched.length > parsed.limit || snapshot.hasMore === true`；`TURN_TASK_FIELDS` = 10 键白名单（同 10.1；**id 仅非空 string 原值保留、脏 id→null；其余仅安全标量**），非标量 / 未知 / 内部字段剥离；成功返回 `{ok:true,tasks,returned,hasMore,readAt,timeZone}`；任务读取抛错 / 非对象 / `ok !== true` / `tasks` 非数组 → `{ok:false, code:'TURN_READ_FAILED', message:'读取当前任务状态失败。'}`（固定安全文案）；空 tasks 合法。
- **写 / 未知 / 两 reader**：`task_create` / `task_complete` / 未知 / 变体名称 → `TURN_TOOL_NOT_ALLOWED`，**0 读取（两 reader 均不触发）**、不解析参数；`executeReadOnlyTurnTool` 上下文**必须同时注入 `readScheduleState` 与 `readTaskState`**（缺任一 → `TypeError`，0 读取）；`actor` / `nowMs` 只来自注入上下文，模型 args 不能覆盖 / 换 owner；**无写函数 / 零 import**。
- **测试新增**（见 §8）：两工具 schema；`get_task_state` 合法调用 / 默认边界 / 严格参数与写工具拒绝 / 读取失败；loop 任务专用首轮 / 混用 / 任务读失败 / 写任务工具整批 0 读；shadow 任务透传。

### 10.3 `loop.js`：两 reader 必填 / 首轮任一允许只读工具读取 / prompt 更新（`:267`；`validateReadOnlyTurnInput` `:219`）

- **两 reader 同为必填**：`readScheduleState` 与 `readTaskState` 均为必填函数；`validateReadOnlyTurnInput` / `runReadOnlyTurn` 缺任一 / 非函数 → `TypeError`（固定中文、0 依赖）；**旧调用只传 `readScheduleState` 被拒绝**；`shadow.runShadowReadOnlyTurn` / probe `runTurnShadowProbe` 缺 `readTaskState` → `SHADOW_INVALID_INPUT`（不调用依赖 / 不回显入参）；`shadow` 将 options 内 `readTaskState` 透传给 loop；两 reader 均传给 `executeReadOnlyTurnTool`。
- **首轮 required 语义**：首次 `callModel` 仍 `toolChoice:'required'`；**任一允许只读工具（`get_calendar_state` 或 `get_task_state`）成功读取一次即可满足 required**，后续 `auto`；不要求必须读日程；`toolCalls:[]` 且尚未成功读取 → `TURN_REQUIRED_READ_MISSING`，固定文案 **“模型未先读取当前日程或任务状态，已拒绝直接作答。”**；同一轮可混用两工具、逐条回填，各自独立新鲜读取（不串读 / 不缓存）。
- **失败语义 / 文案**：6 失败码不变；读取任一 reader 抛错 / `ok !== true` / 集合非数组 → `TURN_READ_FAILED`，固定文案 **“读取当前日程或任务状态失败，未完成本轮回答。”**；写 / 未知工具（含写任务工具）→ `TURN_TOOL_NOT_ALLOWED`，整批 0 读取（两 reader 均不触发）、0 执行、不再调模型，message allowed 列表为 **`get_calendar_state`、`get_task_state`**；坏参数整批 0 读取 `TURN_TOOL_ARGS_INVALID`；限轮 / 限调用 `TURN_MAX_TOOL_ROUNDS`；模型失败 / 空回答 `TURN_MODEL_FAILED`；未读先答 `TURN_REQUIRED_READ_MISSING`。
- **prompt（`buildTurnSystemPrompt`，`:142`）**：明确允许的只读工具仅 `get_calendar_state`（日程）与 `get_task_state`（任务 / 待办）两工具及各自 query / limit；规则更新为只能依据两工具本次读取到的当前事实回答日程或任务问题、未成功读取前不得断言、禁止任何写入 / 创建·修改·删除·改期·取消 / 设提醒 / 创建·完成·取消任务、用户要求写入时明确告知“当前只读验证模式不能修改”、`hasMore` / 截断如实说明、不泄露内部信息；`nowMs` 安全范围与 UTC ISO + 上海墙钟不变。
- **最终回答**：仍仅校验非空字符串并原样返回，**不做内容检测 / 无 claimGuard**；`response.ok` 严格、出站深拷贝、严格 actor / nowMs、历史清洗 / 轮数 / 调用数上限全部保留；返回值形状不变（`ok/content/rounds/reads/modelCalls` 或失败 `code/message` + counts；无 content on failure）。

### 10.4 `shadow.js` / `scripts/turn-shadow-probe.mjs` 适配

- **`shadow.js`**：仍 L4 仅 import `./loop.js`；`runShadowReadOnlyTurn(options)` 先 `validateReadOnlyTurnInput` 再转调 `runReadOnlyTurn`，**`readTaskState` 随 options 原样透传**；缺 `readTaskState` → `SHADOW_INVALID_INPUT`；业务结果 / 失败透传 + 后置 `{mode:'shadow', readOnly:true}`；`SHADOW_FAILED` 运行时异常壳、无内容检测 / 无写 / 不接生产不变；evidenceLine 仍 **34**。
- **`scripts/turn-shadow-probe.mjs`**：导出 `runTurnShadowProbe` 依赖新增 **`readTaskState`**（与 `readScheduleState` 一样由调用方注入，单测全 fake）；CLI main `loadRealProbeDeps` 真实懒加载 `turnEngine/taskState.js` 的 `readTurnTaskState` 并与 `readTurnScheduleState` 一并注入；`buildProbeOptions` 白名单透传 `deps.readTaskState`；`input` 白名单仍仅 `actor/text/history/nowMs`（不接受输入覆盖 reader）；**原门禁 / stdin ≤64KiB / 退出码 / CLI main 双诊断窗口 / provider 失败 stderr 空·exit0 / 安全 report 形状全部不变**；只读工具面变为两个；probe tests **24→25**（新增只调 `get_task_state` 一轮成功：task reader 收到 actor/nowMs/limit:50、schedule reader 0 次、report 形状不变且不泄任务全量）。

### 10.5 测试 / 架构 / counts / 状态

- **测试**：`turn-task-state.test.mjs` **13**（Phase2C-1 新增 11 + **task-81 加固 +2**：`:562` 源码静态只读边界、`:603` 脏 id 防护）；`turn-engine.test.mjs` **43**（33 + 10）；`turn-shadow-probe.test.mjs` **25**（24 + 1）；`turn-state.test.mjs` **8**（不变）；总定向 **89/89**（loop/tools 与 probe 单元测试全 fake；turn-state / turn-task-state 真实临时 SQLite；无真实 LLM）。
- **架构 / 证据**：`fiveLayers.mjs` additions **5 文件**（state3 / tools4 / loop4 / taskState4 / shadow4；**size 417**）；`layer-review.json` **417 entries（行）**；evidenceLine **state31 / tools281 / loop267 / taskState69 / shadow34**；`scripts/turn-shadow-probe.mjs` 为 CLI 脚本，不进层图；**无 claimGuard 层登记**。
- **counts**：manifest **5289 cases / 623 files**（5287→5289 **+2**：task-81 加固 `turn-task-state.test.mjs` 新增 2 tests / hash 变化；taskState.js 源码 hash 不在 p5 manifest）；patterns **629** 不变；`package.json` `p5TestFiles` 不变；Phase2C-1 增量 5265→5289 **+24** = taskState 13（11+2）+ engine +10 + probe +1；files 623 不变（+1 新测试文件在 Phase2C-1 时已计入）；较 task-60 时点 5200 累计 **+89** = Phase2A +32 + Phase2B-1 +9 + Phase2B-2 +24 + Phase2C-1 +24；历史值 5232/32、5241/41/33、5265/65/24/20、5261/61/20、5287/87/11 保留。
- **状态**：HEAD **`0e80a2a2`**（Phase2C-1 已合入；Phase2B-2 `6c91f398`、Phase2B-1 `1e0c6985`、Phase2A `f9ca8e68` 已合入）；**当前工作树 task-81 加固（taskState.js / turn-task-state.test.mjs / manifest，未提交，待复审；HEAD 仍 `0e80a2a2`，工作树改动待提交）**；archtest 20/20、定向 89/89 为 task-82 / Lead 实测口径；P5 全量 / build 待 Lead 实跑（待补结果）；**仍非生产接入、仍只读（日程 + 任务两域，无任何写工具 / 写操作）；真实 LLM E2E / 真实聊天未做；无 claimGuard**。
