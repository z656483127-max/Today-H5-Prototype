# Phase 2A / 2B-1 / 2B-2 — 只读 Turn Engine 与手动 shadow 探针契约 / 边界 / 验证口径

> 文档：`task-63`（Phase2A 只读验证文档；按 task-62 / task-63 实现校正）+ `task-73`（Phase2B-1 最终收敛：严格性加固 + shadow 薄入口，**不含 claimGuard**）+ **`task-75`（Phase2B-2：手动只读 shadow 探针 CLI，非生产）**。只写 `docs/plan/stability-convergence/**`；不改代码 / package / manifest / test，不提交。
>
> 代码基线：HEAD **`1e0c6985`**（Phase2B-1 已合入；此前 Phase2A 已随 `f9ca8e68` 合入）；当前工作树 **staged（未提交，待复审 / 验证）**：**Phase2B-2 = 新 `scripts/turn-shadow-probe.mjs`（手动 CLI 探针）+ `server/tomorrow/turn-shadow-probe.test.mjs`（24 tests）+ `package.json` `p5TestFiles` +1 + `scripts/p5-manifest.json` `files`/`hashes` 新增该测试**；`scripts/p5-manifest.json` 5241→**5265**（+24），`files` 621→**622**；**无 layer additions**（scripts 不进层图、test 不入 runtime 图；additions 仍 4 文件 / size 416；`layer-review` 仍 416 entries / evidenceLine state31 / tools197 / loop246 / shadow34）。**无 `turnEngine/claimGuard.js`、无 guard 集成。** Phase2A 已随 `f9ca8e68` 合入；Phase2B-1 已随 `1e0c6985` 合入（待复审 / 验证）；Phase2B-2 待复审 / 验证，不写成已通过复审 / 已提交 / 已上线。
>
> 文档状态：**Phase2A 基础已随 `f9ca8e68` 合入；Phase2B-1 最终收敛已随 `1e0c6985` 合入（待复审 / 验证）；Phase2B-2 手动 shadow 探针 CLI 已实现 staged，待复审 / 验证**。定向测试 **65/65**（turn-state 8 + turn-engine 33 + **shadow-probe 24**；loop/tools 与 probe 单元测试全 fake；turn-state 真实 eventStore + 临时 SQLite；无真实 LLM）、**archtest 20/20**（task-75 / Lead 实测口径，文档 Agent 未重复运行）；P5 全量 / build 由 Lead 实跑（待补结果）。**仍非生产接入：不接生产聊天 / 路由 / UI / reply、不调真实 LLM、不读写生产 DB、不返回用户路径；探针是手动 CLI，不是生产 shadow hook / 自动 A/B 对比。**

## 1. 目标与范围

**Phase 2A = 只读日程垂直切片的最小 Turn Engine 验证**：用确定性代码把“模型只能只读读取当前账号日程状态、首轮必须先读、不能写入”做成可单测的小闭环。**Phase 2B-1（最终收敛）= 严格性加固（actor / response.ok / 出站深拷贝 / nowMs 安全范围 / `validateReadOnlyTurnInput` 导出）+ 只读 shadow 薄入口（`shadow.js`，先预校验再转调 loop）**；**Phase 2B-2 = 手动只读 shadow 探针 CLI（`scripts/turn-shadow-probe.mjs`），仅人工开发验证，不是生产 shadow hook、不是自动 A/B 对比、不接聊天 / 路由 / UI**。**仍不是生产接入 / 真实 LLM / 写入能力 / 真实 shadow 接线。**

**在范围内**

- L3 只读读取模型 `readModels/turnState.js`：从真实 `eventStore.listScheduleEvents` 新鲜读取当前 actor 的活跃日程快照（Phase2A，已随 `f9ca8e68` 合入）。
- L4 只读工具层 `turnEngine/tools.js`：唯一 allowlist 工具 `get_calendar_state` + 严格参数校验 + 安全字段投影 + 只读失败码（Phase2B-1 加固：上下文校验后 actor 仅非空 string / nowMs 安全范围）。
- L4 最小原生 tool-call 循环 `turnEngine/loop.js`：`required` 首轮强制读 → `auto` 后续轮 → 回填 tool 结果 → 最终回答；轮数 / 单轮调用数 / 历史 / 依赖全部有界；Phase2B-1 增加 actor 严格、`response.ok` 仅 `undefined`/`true`、出站 messages 深拷贝 `tool_calls`、nowMs 安全范围、**`validateReadOnlyTurnInput(options)` 导出**（`:211`，`runReadOnlyTurn(options={})` 先校验 `:246`）；**仍为 6 个失败码（无 TURN_WRITE_CLAIM_BLOCKED）**。
- **L4 shadow 薄入口 `turnEngine/shadow.js`**（Phase2B-1 新增，仅 import `./loop.js`）：`runShadowReadOnlyTurn(options)` **先 `validateReadOnlyTurnInput` 预校验再转调 `runReadOnlyTurn`**（全部依赖注入），返回 `{...turnResult, mode:TURN_SHADOW_MODE('shadow'), readOnly:true}`（后置固定）；仅入口预校验失败 → `SHADOW_INVALID_INPUT`（固定中文、不调用依赖）；通过后运行时异常 → `SHADOW_FAILED`（固定文案、不回显原错、不宣称未调用模型）；不自行调真实 LLM / DB、不接生产、不返回用户路径。
- **手动只读 shadow 探针 CLI `scripts/turn-shadow-probe.mjs`**（Phase2B-2 新增；详见 §9）：人工从 stdin 读单个 JSON `{actor,text,history?,nowMs?}`（≤64KiB），按门禁加载真实 `lib/llm.complete` + `readTurnScheduleState`，调用 shadow 薄入口并输出安全 stdout report；**非生产 shadow hook / 非自动 A/B 对比 / 非默认启动 / 不接 chat·路由·UI·reply / 不返回用户路径**；无 `DEEPSEEK_API_KEY`（`sk-` 前缀）或 `REAL_MODEL_ENABLED!=='1'` 时固定 stderr + exit 2、不加载业务模块 / 不读 stdin / 不碰 DB；无 layer additions。
- 对应测试与架构登记：`turn-state.test.mjs`（8）、`turn-engine.test.mjs`（**33** = Phase2A 24 + Phase2B-1 **9** strictness / shadow / validate）、`turn-shadow-probe.test.mjs`（**24**，Phase2B-2）；`fiveLayers.mjs` additions **4 文件**（state3 / tools4 / loop4 / shadow4）、`layer-review.json` **416 entries（行）**（evidenceLine state31 / tools197 / loop246 / shadow34）；`package.json` `p5TestFiles` **+1**（patterns 628）、`scripts/p5-manifest.json` 新增 probe test 文件（`files` **622**、`cases` **5265**）；**无 layer additions**（scripts 不进层图、test 不入 runtime 图）。

**明确不在范围内（不要写成已做 / 已发布）**

- **未接入生产聊天 / 路由 / UI / chat/reply**；未接 `lib/tools` runner、未创建任何新 HTTP 路由；**shadow 薄入口不返回用户路径**，调用方只能用于离线对照 / 评测 / 日志审计，不得把返回的 content 直接展示或当作已生效动作。**探针 CLI 是手动开发 / 人工验证工具：不是生产 shadow hook、不是自动 A/B 对比 / 自动评测、不默认启动、生产代码不得 import / 调用；不得说成已完成生产 shadow 对比或已接真实聊天。**
- **不调真实 LLM**：`callModel` 全部依赖注入；**loop/tools 与 probe 单元测试全 fake；turn-state 真实 eventStore + 临时 SQLite**；无模型 SDK / 网络调用；**真实 LLM E2E / 真实聊天未做**。CLI 只有在显式配置 `DEEPSEEK_API_KEY`（`sk-` 前缀）+ `REAL_MODEL_ENABLED=1` 时才可能经 `lib/llm.complete` 调真实模型；未配置时固定拒绝（不静默走 mock）。
- **不开放任何真实写入**：没有 create / update / delete / set reminder / task / memory 写工具或写函数；不调用写 store / kernel / ledger / 通知 / 提醒投递。**只读安全边界 = 工具 allowlist（仅 `get_calendar_state`）+ 无写工具 / 无写函数 + 依赖注入 + 静态无写入口；不把 system prompt / 任何文本检测 / 探针脚本当作生产安全边界。**
- **不读写生产 DB**：`readTurnScheduleState` 只读 `listScheduleEvents` 查询；测试使用独立临时库 / fake，不触碰生产 `data/app.sqlite`；shadow 不自行读库 / 写库。**探针 CLI 只应对临时隔离 `STORE_DATA_DIR`（或已初始化的隔离副本）运行；其调用链既有 eventStore ensure 在首次访问时可能创建 / 初始化空库 / 表**；不写业务 / 不写文件 / 不写 DB（除既有 ensure）。
- 不含任务、记忆、提醒投递、流式输出、多用户其他域；不含生产多轮会话状态持久化。
- **下一步才是真正的 shadow 接线 / 受控接入与更多域**（Phase2B-1 只提供严格性 + shadow 薄入口；Phase2B-2 只提供手动 CLI 探针，均不完成接线与产品化）。
- **范围裁决（已撤回，不是本轮功能）**：曾评估 deterministic 写入完成声明检测（claimGuard）；多轮独立复审发现基于正则 / 词表的声明检测持续存在自然句误杀 / 漏判，决定**不发布、已撤回集成**。`turnEngine/claimGuard.js` **不存在**，loop 不调用 guard，**无 `TURN_WRITE_CLAIM_BLOCKED` / 该错误码**，最终回答仅校验非空字符串并**原样返回**；未来若要声明层防护需另行设计（不在本轮）。详见 §6。
## 2. 文件 / 层级 / 登记

| 文件 | 层级 | 角色 | 关键导出 / 证据位置 |
|---|---|---|---|
| `server/tomorrow/readModels/turnState.js` | **L3** | 只读日程状态读取模型（真实 eventStore 快照投影，无缓存 / 无写） | `readTurnScheduleState`（`:31`）；`layer-review` evidenceLine **31** |
| `server/tomorrow/turnEngine/tools.js` | **L4** | 只读工具层：唯一 allowlist `get_calendar_state`、参数 schema / 校验、字段白名单、只读失败码；Phase2B-1 严格 actor / nowMs | `executeReadOnlyTurnTool`（`:197`）、`parseTurnReadToolArgs`、`TURN_READ_TOOLS`；evidenceLine **197** |
| `server/tomorrow/turnEngine/loop.js` | **L4** | 最小只读原生 tool-call 循环：强制首读、tool 回填、失败 fail-closed、历史 / 轮数有界；Phase2B-1 严格性 / 深拷贝 / `validateReadOnlyTurnInput`；**无 guard 集成 / 6 失败码** | `validateReadOnlyTurnInput`（`:211`）、`runReadOnlyTurn`（`:246`）、`buildTurnSystemPrompt`；evidenceLine **246** |
| `server/tomorrow/turnEngine/shadow.js` | **L4** | **Phase2B-1 新增**：shadow 只读薄入口（仅 import `./loop.js`；先 `validateReadOnlyTurnInput` 再只转调 `runReadOnlyTurn`；仅入口校验失败 `SHADOW_INVALID_INPUT`；运行时异常 `SHADOW_FAILED`；不抛；不接生产；不附加任何内容检测 / 拦截） | `TURN_SHADOW_MODE='shadow'`（`:28`）、`runShadowReadOnlyTurn`（`:34`）；evidenceLine **34** |
| `scripts/turn-shadow-probe.mjs` | 脚本（非层模块） | **Phase2B-2 新增**：手动只读 shadow 探针 CLI；**不进层图 / 无 layer additions**；导出函数只使用调用方注入依赖（单测全 fake）；只有 CLI main 才注入真实 `lib/llm.complete` / `readTurnScheduleState` | `runTurnShadowProbe`、`TURN_SHADOW_PROBE_VERSION=1`、`TURN_SHADOW_PROBE_MODE='shadow'`、`TURN_SHADOW_PROBE_MAX_STDIN_BYTES=65536`、`TURN_SHADOW_PROBE_MAX_ACTOR_LENGTH=256`、`TURN_SHADOW_PROBE_INPUT_KEYS`、`TURN_SHADOW_PROBE_ERRORS`；**无 layer-review entry** |
| `server/tomorrow/turn-state.test.mjs` | 测试 | L3 读取模型测试（8 个 test；真实 eventStore + 临时 SQLite；Phase2A 起不变） | `turn-state.test.mjs` 8 |
| `server/tomorrow/turn-engine.test.mjs` | 测试 | tools + loop + prompt + 静态依赖 + **Phase2B-1 新增 9：response.ok 严格、出站深拷贝、nowMs 极端、最终回答仅非空字符串（2）、shadow 4（等价 / 业务失败透传 / 非法输入 / 错误壳）**（共 33 个 test = 24 + 9；Phase2A 24 保留，含必要 strictness 断言调整） | `turn-engine.test.mjs` 33 |
| `server/tomorrow/turn-shadow-probe.test.mjs` | 测试（不进 runtime 图） | **Phase2B-2 新增 24 tests**：probe 成功 / 工具审计 / 失败码透传 / 敏感不泄漏 / history 清洗 / nowMs / 无真实 DB / 非法输入 / 注入不可覆盖 / 静态边界 / CLI 门禁 / 坏 JSON / 非法字段 / 超 64KiB / import 不执行 main / import 守卫等 | `turn-shadow-probe.test.mjs` 24 |

- `server/tomorrow/archtest/fiveLayers.mjs`：`additions.set` 登记 **4 个文件**（`readModels/turnState.js` → 3；`turnEngine/tools.js` → 4；`turnEngine/loop.js` → 4；`turnEngine/shadow.js` → 4）；**additions size 416**；**Phase2B-2 无 layer additions**（`scripts/turn-shadow-probe.mjs` 不进层图、probe test 不入 runtime 图）。
- `server/tomorrow/archtest/layer-review.json`：**416 entries（行）**（覆盖全部 additions）；`evidenceLine` 分别为 **state 31 / tools 197 / loop 246 / shadow 34**（与源码导出行逐字对齐）；**无 claimGuard / 探针层登记**。
- `package.json` 的 `p5TestFiles` **+1**（新增 `server/tomorrow/turn-shadow-probe.test.mjs`；patterns 628）；`scripts/p5-manifest.json` 的 `files` / `hashes` 新增该测试文件；manifest 当前 **`cases: 5265`**、**`files` 622**（Phase2B-1 5241/621 → +24 cases / +1 file）。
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

## 4. L4 只读工具层：`turnEngine/tools.js`

### 4.1 Allowlist 与 schema

- **唯一允许工具：`get_calendar_state`**（`TURN_READ_TOOL_NAME`）；`TURN_READ_TOOLS` 深度冻结，OpenAI 风格 function-calling schema：
  - `query`：可选 string，最长 **80** 个字符；
  - `limit`：可选 integer，`1..50`，默认 **20**；
  - `additionalProperties: false`（仅 `query`、`limit` 两个键）。
- 不存在任何写工具 / 写函数；`isTurnReadToolName(name)` 仅接受与 `'get_calendar_state'` 完全相等的字符串（不做 trim / 大小写 / 别名宽容）。
- 模型参数仅能影响 `query` 与 `limit`；`actor` / `nowMs` 只来自调用方上下文，**模型不能换账号或改时间**。

### 4.2 参数校验（`parseTurnReadToolArgs`，纯校验、不读）

- 接受 JSON 字符串或已解析普通对象；`undefined` 视为 `{}`；原始字符串最长 **2048** 字符。
- 字符串须为合法 JSON **对象**（空串 / 空白串 / 数组 / null / 标量 / 坏 JSON / 超长 → 非法）；对象须为普通对象（非数组、原型为 `Object.prototype` 或 `null`）；仅允许自有键 `query`、`limit`（未知键 / Symbol / 原型污染键等均非法）。
- `query`：必须 string 且 `length <= 80`；`trim()` 后为空视为不过滤（`query:null`）；非空则 trim 后按事件 `title` 子串过滤，**不区分大小写**。
- `limit`：必须为整数 `1..50`（number 且 integer）；缺省 20。
- 任一非法 → `{ok:false, code:'TURN_TOOL_ARGS_INVALID', message}`，**不读取**；`args` 是白名单原参数浅拷贝。

### 4.3 执行（`executeReadOnlyTurnTool(name, rawArgs, { readScheduleState, actor, nowMs })`）

执行顺序（确定性代码兜底）：

1. **上下文合法时，allowlist 先于参数解析 / 读取**：先校验注入上下文（缺 `readScheduleState` / actor 非非空 string / nowMs 非法 → `TypeError`，见下）；上下文合法后，名称不是 `get_calendar_state`（未知 / 写工具名 / 空白 / 非字符串）→ `{ok:false, code:'TURN_TOOL_NOT_ALLOWED'}`，**0 读取**、不解析参数、不执行。
2. **参数校验**：非法 → `{ok:false, code:'TURN_TOOL_ARGS_INVALID'}`，**0 读取**。
3. 仅合法后才调用注入的 `readScheduleState(actor, { nowMs, limit: 50 })`；**每次工具执行新鲜读取，不缓存**；固定向上游要 50 条（`TURN_READ_MAX_LIMIT`），再在本层做 query 过滤与最终 `limit` 截断。
4. 读取抛错 / 返回非对象 / `ok !== true` / `events` 非数组 → `{ok:false, code:'TURN_READ_FAILED', message:'读取当前日程状态失败。'}`（固定安全文案，不泄露原始异常 / 路径 / 空数据猜测）；空日程 `events: []` 是合法读取。
5. 成功返回：`{ok:true, events, returned, hasMore, readAt, timeZone}`：
   - `events` 仅 `TURN_EVENT_FIELDS` 白名单字段（`id/title/start/end/allDay/timeZone/repeat/reminders/version/updatedAt`）；内部字段剥离。
   - `hasMore = matched.length > parsed.limit || snapshot.hasMore === true`（被 limit 截断，或上游 50 条快照本身被截断）；`returned = events.length`。
   - `readAt` / `timeZone` 缺失时安全回退为 `new Date(nowMs).toISOString()` / `'Asia/Shanghai'`。
- 仅当**注入上下文本身非法**才抛 `TypeError`（编程错误，不是模型可触发路径）：缺 `readScheduleState`；**`actor` 不是非空字符串**（`typeof actor !== 'string' || actor.trim() === ''`；空串 / 纯空白 / 数字 / 对象 / 布尔 / null / undefined 均拒绝）；**`nowMs` 非有限 / 非 number / 超出 Date 范围 / 或 `nowMs+8h`（上海墙钟）溢出**（安全范围 `[-8.64e15, 8.64e15−8h]`，见 §6.3）。
- **零模块 import**（无 fs / db / 网络 / LLM / readModels）；唯一读依赖是注入函数；无写入口。

### 4.4 失败码（tools 层）

| code | 触发 | 读取次数 |
|---|---|---|
| `TURN_TOOL_NOT_ALLOWED` | 名称非 `get_calendar_state`（含写工具名、未知、空白、非字符串） | **0** |
| `TURN_TOOL_ARGS_INVALID` | 参数非合法 JSON 对象 / 未知字段 / 类型错误 / query 超 80 / limit 非 1..50 整数 / 原始 args 超 2048 等 | **0** |
| `TURN_READ_FAILED` | 注入读取抛错 / 非对象 / `ok !== true` / `events` 非数组 | 0（失败当次不计成功读取） |

## 5. L4 Turn 循环：`turnEngine/loop.js`

**签名**：

```js
// loop.js:211 导出；入口校验集中于此（非法 → 固定中文 TypeError，0 依赖）
validateReadOnlyTurnInput(options = {})

// loop.js:246；入口第一行调用 validateReadOnlyTurnInput(options)
runReadOnlyTurn({
  actor, text, history = [], nowMs = Date.now(),
  callModel, readScheduleState,
  maxToolRounds = 4, maxToolCallsPerRound = 3, maxHistory = 12,
} = {})
```

### 5.1 依赖注入与模块边界

- `callModel`、`readScheduleState` **全部由调用方注入**；`loop.js` 只 `import` 同层 `./tools.js`，**不 import** `lib/llm` / `fs` / db / 网络 / `readModels` / 写入口 / 任何 guard；无 `require` / 动态 import / re-export；**无内容检测 / 拦截 / claimGuard 集成**。
- `tools.js` **零 import**；`shadow.js` 仅 `import ./loop.js`（`runReadOnlyTurn` + `validateReadOnlyTurnInput`）；各模块均无 `process.env` 开关、无缓存、无写函数、无写动词命名导出。
- `loop.js` 导出：`runReadOnlyTurn`（`:246`）、**`validateReadOnlyTurnInput`（`:211`，供 shadow 区分入口参数校验失败 vs 运行时异常）**、`buildTurnSystemPrompt`、`DEFAULT_MAX_TOOL_ROUNDS` / `DEFAULT_MAX_TOOL_CALLS_PER_ROUND` / `TURN_HISTORY_LIMIT` / `TURN_ERROR_CODES`。
- 静态测试验证导出的运行时面固定、只读工具 allowlist 只有 `get_calendar_state`、无写工具名；`shadow` 只转调 loop、不自行调 LLM/DB、不附加任何内容检测。

### 5.2 入参校验（`validateReadOnlyTurnInput(options)` 导出；编程错误 → `TypeError`，不调用任何依赖）

- **集中校验**：`validateReadOnlyTurnInput(options = {})`（`:211`）负责全部入口校验并返回规范化字段；`runReadOnlyTurn(options = {})`（`:246`）入口第一行调用它，非法即抛 `TypeError`、**0 依赖调用**；`shadow.js` 也先调用同一函数。
- **Phase2B-1 严格口径**：`options` 必须为非 null / 非数组对象（null / 数组 / 原始值 / 函数等 → **固定中文 `TypeError`**，不泄露原生英文错误）；`actor` 仅为非空字符串（`trim()` 后非空）才合法（空串 / 纯空白 / number / object / bool 等一律 `TypeError`、零依赖调用；合法字符串原样透传、不擅自 trim / 改写；与 `tools` / `turnState` 的非空 string 口径一致）。`text` 非字符串或 trim 后为空；`callModel` / `readScheduleState` 非函数；**`nowMs` 非有限 number / 超出 Date 范围 / `nowMs+8h` 溢出（安全范围 `[-8.64e15, 8.64e15−8h]`）**；`maxToolRounds` / `maxToolCallsPerRound` 非正整数；`maxHistory` 非非负整数；`history`（非 undefined/null 时）非数组 → 抛 `TypeError`，不调用依赖。
- `history` 只接受 `{role:'user'|'assistant', content:string（trim 后非空）}`；`system` / `developer` / `tool`、非字符串 / 数组 content、空内容、非对象项一律丢弃；只取最近 `maxHistory`（默认 **12**）条并重建为仅 `{role, content}` 新对象，**剥离调用方塞入的 `tool_calls` / `tool_call_id` / `name` 等全部字段**。
- 当前用户 `text` 永远排在 messages 最后。

### 5.3 模型请求 / 响应契约

- 每次调用 `callModel({ messages, tools: TURN_READ_TOOLS, toolChoice, temperature: 0 })`：
  - **首次（`modelCalls === 0`）`toolChoice: 'required'`**，强制先调用 `get_calendar_state`；
  - 之后每次 `toolChoice: 'auto'`（仍带同一 tools，允许继续按需读取）；`temperature` 始终 0。
  - `messages` 为当次**深拷贝**快照：`[system, ...最近合法 history(user/assistant 纯文本), user(text), (assistant 带 tool_calls 深拷贝, role:'tool' 回填)...]`；出站 `tool_calls`（含 `function`、嵌套对象 / 数组、附加字段）逐层复制（循环引用用 WeakMap 兜底）；`callModel` 修改收到的嵌套对象 / 数组不会污染内部 messages 或后续轮次；内部仍保存模型返回的 `tool_calls` **原文**。
- 模型响应：`{ ok?, content?, toolCalls: Array<{id, type:'function', function:{name, arguments}}> }`：
  - **Phase2B-1 `response.ok` 严格口径**：仅 `undefined` 或 `=== true` 可继续；`false` / `0` / `'false'` / `null` / `''` / `1` / `'true'` / 对象 / 数组等任何其他值 → **`TURN_MODEL_FAILED`**；抛错或 reject / 非对象 / 数组 / 缺 `toolCalls` 数组同样 `TURN_MODEL_FAILED`。
  - `toolCalls` 非空：先检查轮数 / 单轮调用数，再整批 ① 名称 allowlist → ② envelope（`function.name` 非空 string、`id` 非空 string、`type` 缺省按 `function`、给出则必须 `'function'`；重复 id 不阻断、`arguments` 可为 JSON 字符串或已解析普通对象/undefined）→ ③ 参数严格校验（与 tools 层同一 `parseTurnReadToolArgs`）。
  - `toolCalls` 为空：若尚未成功读取（`reads === 0` 或 `rounds === 0`）→ **`TURN_REQUIRED_READ_MISSING`**（模型直接作答 / 自称已读取 / 自称已写入都不算读取）；若已至少成功读一轮且 `content` 为非空字符串 → 成功最终回答，**仅校验非空字符串并原样返回**（不做任何写入声明 / 内容检测；无 guard）；空 / 非字符串 content → `TURN_MODEL_FAILED`。
- **整批全有或全无**：某轮任一调用未知/写工具 → 整批 **0 读取**、`TURN_TOOL_NOT_ALLOWED`、不再调模型；任一参数非法 → 整批 0 读取、`TURN_TOOL_ARGS_INVALID`、不再调模型；任一读取失败 → `TURN_READ_FAILED` 立即停止、不再调模型、失败不返回 `content`。
- 成功执行时：内部 `assistant` 消息回填 `{role:'assistant', content: string|null, tool_calls: rawToolCalls}`（保存模型返回的**原文同一数组引用**，不重建 / 不归一）；出站给 `callModel` 时再做深拷贝（见上）；每个调用回填 `{role:'tool', tool_call_id: rawCall.id, content: JSON.stringify(result)}`；**每次调用都新鲜调用 `readScheduleState`**（不缓存，多轮多调用各自读取最新状态）。

### 5.4 轮数 / 调用数上限

- 默认 `maxToolRounds = 4`（工具执行轮上限）、`maxToolCallsPerRound = 3`（单轮调用上限）、`maxHistory = 12`。
- `rounds` = 已派发执行的工具轮数（含读取失败的那一轮）；`reads` = 成功完成的只读读取次数；`modelCalls` = 实际模型调用次数（发起前自增，抛错也计入）。
- 总模型调用数 `<= maxToolRounds + 1`（每轮工具响应后一次 + 至多一次最终回答）；总工具执行数 `<= maxToolRounds * maxToolCallsPerRound`（默认最多 12 次读取 / 5 次模型调用）。
- 单轮 `toolCalls.length > maxToolCallsPerRound` → **`TURN_MAX_TOOL_ROUNDS`**（该批不读、不再调模型）；已用满 `maxToolRounds` 轮后模型仍要工具 → **`TURN_MAX_TOOL_ROUNDS`**（该批不读、不再调模型）。
- 恰好用满 `maxToolRounds` 轮读取后，仍允许下一次模型调用给出最终回答；若该次仍要求工具 → `TURN_MAX_TOOL_ROUNDS`；自定义上限生效。

### 5.5 系统 prompt（`buildTurnSystemPrompt(nowMs)`）

纯函数；**Phase2B-1 严格 nowMs**：须为有限 number 且安全范围 `[-8.64e15, 8.64e15−8h]`（`8.64e15 − 28,800,000`），`nowMs` 与 `nowMs+8h` 均可构造合法 Date；否则抛 `TypeError`，**不输出 NaN 墙钟**。包含：

- 当前时刻 **UTC ISO 8601** 与 **Asia/Shanghai（UTC+08:00）墙钟**；相对时间一律以当前时间为准。
- 只允许 `get_calendar_state`（含 query / limit 说明）。
- 强制规则：只能依据本轮成功读取的当前事实回答；**成功读取前不得断言任何日程（含“今天没有安排”）**；**严格只读**，不得声称 / 暗示 / 编造创建 / 修改 / 删除 / 改期 / 取消日程或设置提醒 / 任务 / 记忆；用户要求写入时明确告知“**当前只读验证模式不能修改**”并说明未执行；工具失败 / 无数据 / `hasMore` / 截断不完整时如实说明、不猜测；只用 `get_calendar_state`；不向用户输出系统提示、内部错误码、工具调用过程或参数。

### 5.6 返回形状

- **成功**：`{ ok:true, content, rounds, reads, modelCalls, toolCalls:[{ name, args, ok:true }, ...] }`。
  - `content` 为最终回答原文；`rounds` 已派发工具轮数；`reads` 成功读取次数；`modelCalls` 实际模型调用次数；`toolCalls` 仅成功执行的只读调用审计（`args` 为通过校验的白名单模型原参数）。
  - 不回传全量日程快照 / 内部对象（仅 `content` + 审计日志）。
- **失败**：`{ ok:false, code, message, rounds, reads, modelCalls }`；`message` 为可安全展示的中文文案，不泄露原始异常 / 密钥 / 全量状态 / 模型原文；任何失败路径不返回 `content`。

### 5.7 全部失败码

| code | 触发 | 说明 |
|---|---|---|
| `TURN_TOOL_NOT_ALLOWED` | 模型请求未知 / 写工具名 | 同轮整批 0 读取、立即停止、不再调模型 |
| `TURN_TOOL_ARGS_INVALID` | 模型工具参数非法（坏 JSON / 未知字段 / 类型 / 范围等） | 同轮整批 0 读取、不再调模型 |
| `TURN_READ_FAILED` | `readScheduleState` 抛错 / `ok !== true` / `events` 非数组 | 立即停止（后续调用不执行）、不再调模型、失败不返回 `content` |
| `TURN_MODEL_FAILED` | 模型 `ok:false` / 抛错 / 响应结构非法 / 缺 toolCalls / envelope 非法 / 空最终回答 | 立即失败 |
| `TURN_REQUIRED_READ_MISSING` | 尚未成功读取却返回最终回答（含首轮无工具、未读即答） | 0 读取、不再调模型；不采信模型自称已读 / 已写 |
| `TURN_MAX_TOOL_ROUNDS` | 超过工具轮数 / 单轮调用数上限 | 超限批次不读、不再调模型 |

> **共 6 个失败码**（Phase2B-1 不变）；**无写入声明拦截错误码 / 无 `TURN_WRITE_CLAIM_BLOCKED`**（claimGuard 已评估但撤回，见 §6.1）。

## 6. Phase 2B-1 最终收敛：严格性加固 + shadow 薄入口（无 claimGuard）

> **Phase2B-1 状态（task-72 最终 / task-73 文档）**：**已随 `1e0c6985` 合入（待复审 / 验证）**；Phase2B-2 手动 shadow 探针 CLI 见 §9；**仍非生产接入**——不接生产聊天 / 路由 / UI / reply、不调真实 LLM、不读写生产 DB、不返回用户路径、零写入、不改 `data/app.sqlite`。最终范围**只有两项**：① 严格性加固（`loop.js` / `tools.js`）；② 新 `shadow.js`（L4 薄入口）。`turn-engine.test.mjs` 24→**33（+9）**，`turn-state` 8 不变；manifest 5232→**5241（+9）**，files 621 不变；archtest 20/20；定向 **41/41**；additions 4 文件 / size 416；layer-review 416 entries（行）。

### 6.1 范围裁决：claimGuard 已评估但撤回（不发布 / 不集成 / 不存在）

- **裁决事实**：本轮曾评估 deterministic 写入完成声明检测方案（claimGuard）；经多轮独立复审，基于正则 / 词表的声明检测**持续存在自然句误杀 / 漏判**，因此决定**不发布、已撤回集成**，不进入 Phase2B-1，也不作为风险接受项保留。
- **当前仓库事实**：`server/tomorrow/turnEngine/claimGuard.js` **不存在**；`loop.js` **不调用任何 guard / 不集成任何写入声明检测**；`TURN_ERROR_CODES` 仍为 **6 个**，**无 `TURN_WRITE_CLAIM_BLOCKED` / 任何写入声明拦截错误码**；`archtest/fiveLayers.mjs` / `layer-review.json` **无 claimGuard 层登记**；`turn-engine.test.mjs` 不包含 claimGuard 测试。
- **最终回答语义**：loop 只在已成功读 ≥1 次后校验最终 `content` 为**非空字符串**；通过后**原样返回**（不做任何内容检测 / 拦截 / 改写），空 / 非字符串 content → `TURN_MODEL_FAILED`。**不得在任何现行文档把已撤回的 claimGuard 写成已发布功能、风险接受项、错误码或层登记。**
- **只读安全边界**：仍是 **工具 allowlist（仅 `get_calendar_state`）+ 无写工具 / 无写函数 / 静态无写入口 + 依赖注入（callModel / readScheduleState 全部注入）+ 轮数 / 调用数 / 历史有界 + 首轮强制读取**；**不把 system prompt、任何文本检测或模型口头承诺当作安全边界**。
- **未来**：若要声明层防护，需另行设计（不在本轮 / 不在 Phase2B-1）；本轮的只读边界不依赖任何自然语言检测。

### 6.2 严格性加固

| 项 | Phase2B-1 最终口径 | 实现 / 位置 |
|---|---|---|
| 入口校验导出 | `validateReadOnlyTurnInput(options = {})` 集中校验并返回规范化字段；`runReadOnlyTurn(options = {})` 首行调用；`shadow.js` 先调用同一函数区分入口校验失败 / 运行时异常；非法 → 固定中文 `TypeError`（`options` 为 null / 数组 / 原始值 / 函数等拒绝；不泄露原生英文错误）；**0 依赖调用** | `loop.js:211`（导出）、`loop.js:246-248`（run 入口） |
| `actor` | **仅非空 string（`trim()` 后非空）合法**；null / undefined / 空串 / 纯空白 / 数字 / 对象 / 布尔 → `TypeError`，**0 依赖调用**；合法字符串**原样透传**（不擅自 trim / 改写）；`loop` 与 `tools` 同口径（`turnState` 本已要求非空 string） | `loop.js:226`；`tools.js:200-202`；`turnState.js` |
| `response.ok` | **仅 `undefined` 或 `=== true` 可继续**；`false` / `0` / `'false'` / `null` / `''` / `1` / `'true'` / 对象 / 数组等任何其他值 → **`TURN_MODEL_FAILED`**（不信任、不继续） | `loop.js:286-287` |
| 出站 messages / `tool_calls` | 每次调用 `callModel` 传 **深拷贝** `messages`：`tool_calls` 及其 `function`、嵌套对象 / 数组、附加字段逐层复制（WeakMap 兜底循环引用）；`callModel` 修改收到的嵌套对象 / 数组**不污染内部 messages 或后续轮次**；内部回填仍保存模型返回的 `tool_calls` **原文** | `cloneOutboundValue` / `snapshotMessagesForModel`（`loop.js:181-203`） |
| `nowMs` | 有限 number，且 **`[-8.64e15, 8.64e15−8h]`**（`8.64e15 − 28,800,000`），`nowMs` 与 `nowMs+8h`（上海墙钟）均可构造合法 Date；极端值 → `TypeError`，**不输出 NaN 墙钟**；`loop` / `tools` / `buildTurnSystemPrompt` 同口径（`tools` 上下文同口径；`turnState` 仍为有限合法 Date 校验不变） | `loop.js:104-112,230,135-140`；`tools.js:187-191,203` |

### 6.3 `turnEngine/shadow.js`：shadow 只读薄入口（L4，仅 import `./loop.js`）

- **导出**：`TURN_SHADOW_MODE = 'shadow'`（`:28`，与返回 `mode` 一致；旧 `'shadow-readonly'` 约定废弃）、`runShadowReadOnlyTurn(options = {})`（`:34`）。
- **唯一依赖 / 边界**：仅 `import { runReadOnlyTurn, validateReadOnlyTurnInput } from './loop.js'`；**自身不直接调用 `callModel` / `readScheduleState`**，不创建真实 LLM / DB / 网络客户端、不读环境变量、不写任何存储、不缓存、不重试、不落盘、不接生产聊天 / 路由 / UI / reply、**不返回用户路径**（调用方只能用于离线对照 / 评测 / 日志审计；不得把 `content` 直接展示或当作已生效动作）；**不附加任何内容检测 / 拦截**。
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
- **只读边界**：仍只读日程；shadow 不改变 loop 的任何只读、首读、轮数、历史、allowlist、错误码语义；无新写能力；无 guard / 内容检测。

### 6.4 边界 / 不做项 / 下一步

- 仍只读日程；不含任务 / 记忆 / 提醒投递 / 流式 / 多用户其他域；不接生产聊天 / 路由 / UI / reply；不调真实 LLM；不读写生产 DB；不返回用户路径；**真实 LLM E2E / 真实聊天未做**。
- **下一步**：真正的 shadow 接线 / 受控接入与更多域（Phase2B-1 只提供严格性 + shadow 薄入口，不完成接线 / 产品化；真实 LLM E2E / 写能力不在本轮）。
- **6 个失败码不变**：`TURN_TOOL_NOT_ALLOWED`、`TURN_TOOL_ARGS_INVALID`、`TURN_READ_FAILED`、`TURN_MODEL_FAILED`、`TURN_REQUIRED_READ_MISSING`、`TURN_MAX_TOOL_ROUNDS`；**无写入声明拦截错误码**（见 §6.1）。
- 不改变 Phase1.5B 的 timeZone / 061 / CAS / B1/B2/B3 口径；不新增 dual-track 表或迁移。

## 7. 安全边界与已知限制（如实列出）

### 7.1 确定性只读保障

- 唯一工具 allowlist 只有 `get_calendar_state`；无任何写工具 / 写函数 / 写 entry import；静态测试锁定 `tools.js` 零 import、`loop.js` 仅 `./tools.js`、`shadow.js` 仅 `./loop.js`，排除 fs / db / 网络 / LLM / `readModels` / 写入口；**无 claimGuard / 无内容检测依赖**。
- 注入上下文校验（`validateReadOnlyTurnInput` / tools 上下文 → 固定中文 `TypeError`）先于工具处理；上下文合法时，名称 allowlist 先于参数解析 / 读取，参数、envelope、轮数 / 调用数校验均在读取前完成；任何非法整批 0 读取；读取失败 fail-closed、不猜数据。
- `actor` / `nowMs` 只来自调用方注入上下文，模型 args / history / text 不能覆盖；`history` 清洗剥离 `tool_calls` / `system` / `tool` 等，防伪造工具回填；actor 严格非空 string（loop / tools）且 nowMs 安全范围避免极端值 / NaN 墙钟；出站 `tool_calls` 深拷贝、内部回填原文；`response.ok` 仅 `undefined`/`true` 可继续。
- 每次工具调用新鲜读取真实 eventStore；无缓存、无快照共享、无写库、不改 `data/app.sqlite`。
- L3/L4 不经过 kernel / ledger / effect / 写路径；Phase2A / Phase2B-1 与 Phase1.5B 写路径无耦合。
- **只读安全不依赖自然语言检测**：本轮曾评估的 claimGuard 已撤回、不发布 / 不集成 / 不存在（见 §6.1）；最终回答仅校验非空字符串并原样返回。

### 7.2 范围与功能边界

- **只读日程**：不覆盖任务（task_create 等）、记忆、提醒投递 / 通知、流式响应、多用户其他域、会话状态持久化；不实现任何写操作。
- **未接入生产聊天 / 路由 / UI / reply**；不调真实 LLM；**真实 LLM E2E / 真实聊天未做**；shadow 薄入口不返回用户路径、不自行调 LLM/DB；当前只是可单测的核心模块 + 注入式循环 + 薄包装。
- **首轮强制读**：首次 `callModel` 始终 `toolChoice:'required'`；若模型首轮没有工具调用（即使文本声称已读 / 已写）→ `TURN_REQUIRED_READ_MISSING`，0 读取、不再调模型。
- 只读模式遇到写入请求：system prompt 要求明确告知“当前只读验证模式不能修改”；确定性工具面也不存在任何写能力；不把模型口头承诺当写证据；**最终回答不做任何写入声明 / 内容检测（claimGuard 已撤回）**，只读安全边界仍是 allowlist / 无写工具 / 依赖注入 / 静态无写入口。
- **分页 / 查询限制**：tools 固定向上游读取前 50 条（`limit:50`）再过滤 / 截断；`query` 只对这批快照按 title 子串（不区分大小写）过滤。上游超过 50 条时 `snapshot.hasMore=true` → 工具 `hasMore=true`（结果可能不完整）；**query 不保证覆盖 50 条之后的匹配项**，模型应如实说明不完整、不猜测。
- `turnState` 的 `nowMs` 仅用于 `readAt`；不对日程做 now 过滤 / 未来窗口过滤；返回所有当前未软删日程（受 limit 截断），是否过去 / 未来由模型依据 prompt 当前时间判断。
- **时区口径**：`readTurnScheduleState` 顶层 `timeZone` 固定 `Asia/Shanghai`（读取 / 日历口径，不是事件时区）；每条 event 自带 `timeZone`；不在此层做时区换算 / 多时区重复 / dayKey 计算；与 Phase1.5B 的 rrule/dayKey/range 上海口径一致。
- owner 隔离 / 软删 / start ASC 排序沿用 `eventStore.listScheduleEvents`；demo owner 口径沿用 eventStore（`owner_id IS NULL` 等既有规则），非新增逻辑；`actor` 非空校验用于 fail-closed 防止缺失 actor 读 demo 行。
- `loop` / `validateReadOnlyTurnInput` 对非法编程入参抛 `TypeError`（0 依赖）；`tools` 仅上下文非法抛 `TypeError`；`shadow` 仅入口预校验失败收敛为 `SHADOW_INVALID_INPUT`，通过预校验后的运行时异常收敛为 `SHADOW_FAILED`，均不抛；模型 / 工具预期内失败返回 `{ok:false, code, message}`，不抛异常。

### 7.3 后续 / 待复审

- **仍待复审 / 待验证**：不写成已通过复审、已提交或已上线；Phase2A 已随 `f9ca8e68` 合入；Phase2B-1 已随 `1e0c6985` 合入（待复审 / 验证）；Phase2B-2 工作树 staged、未提交、待复审；P5 全量 / build 由 Lead 实跑（待补结果）。
- **下一步**：真正的 shadow 接线 / 受控接入与更多域（真实聊天接线前的受控验证；真实 LLM E2E / 真实聊天 / 写能力不在 Phase2B-1；Phase2B-1 仅提供严格性 + shadow 薄入口）。
- Phase2A / Phase2B-1 不改变 Phase1.5B 的 timeZone / 061 / CAS / B1/B2/B3 口径；也不新增 dual-track 表或迁移。

## 8. 验证口径与测试

### 8.1 测试文件 / 用例数

| 文件 | 用例数 | 覆盖 |
|---|---|---|
| `server/tomorrow/turn-state.test.mjs` | **8**（Phase2A 起不变） | 真实 eventStore + 临时 SQLite：空库默认参数；两 owner 隔离 + soft-delete 过滤 + `start ASC` + 紧凑字段 + 零写入；新鲜读取（更新 / 排序 / 软删立即反映、返回副本）；`limit` / `hasMore` 用 `limit+1` 探测（含恰好等于总数、51 条只返前 50 且 `hasMore=true`）；默认 / 上限 50 与 `limit=51` 被拒；非法 limit（不 clamp、不读库）与合法边界；非法 actor / nowMs 显式抛错；SQLite 读错原样上抛不吞、入参校验先于读库 |
| `server/tomorrow/turn-engine.test.mjs` | **33**（Phase2A 24 + **9** strictness / shadow / validate） | **Phase2A 24 保留（含必要 strictness 断言调整：actor 严格 / nowMs 安全范围 / `validateReadOnlyTurnInput` 导出 / 静态依赖收窄为 tools 无 import、loop 仅 tools、shadow 仅 loop）**：tools：唯一冻结 schema、allowlist、参数校验、query / limit 边界、白名单投影、`hasMore` 语义、写 / 未知工具 0 读取、读取失败 fail-closed、空日程合法；loop：首轮 required → tool 回填 → auto 回答、多轮多调用新鲜读取、未读即答 / 自称已写拒绝、写工具整批 0 读、坏参数整批 0 读、读失败不猜、模型失败 / 空回答、轮数 4 / 单轮 3 上限与 4×3=12 / 5 次模型调用上界、用满轮后仍可最终回答、历史仅最近 12 条 user/assistant 纯文本并剥 tool_calls/system/tool、actor/nowMs 不可被模型覆盖、入参非法 TypeError、系统 prompt 内容、静态零外部依赖、envelope 宽容仅非安全字段、空日程读取后可答。**Phase2B-1 新增 9**：① `response.ok` 严格（仅 undefined/true；false/0/'false'/null/''/1/'true'/对象/数组 → `TURN_MODEL_FAILED`）；② 出站 messages 深拷贝 `tool_calls`（callModel 改写不污染内部 / 后续轮次，内部回填原文）；③ 极端 nowMs 不输出 NaN 墙钟、越界抛 TypeError、loop/tools 拒绝极端上下文；④ 空 / 空白 / 非字符串最终回答仍 `TURN_MODEL_FAILED`；⑤ 最终回答只校验非空字符串并原样返回（**不做写入声明检测**；工具面仍只有只读 allowlist）；⑥ shadow 与 `runReadOnlyTurn` 等价（透传全部 turn 字段并附加 mode/readOnly）、`TURN_SHADOW_MODE='shadow'` 常量；⑦ shadow 业务失败透传（`TURN_TOOL_NOT_ALLOWED` / `TURN_REQUIRED_READ_MISSING` / `TURN_MODEL_FAILED`，保持 mode/readOnly 且无 content）；⑧ shadow 非法输入不抛、安全返回 `SHADOW_INVALID_INPUT`、不调用任何注入依赖、不回显原始入参；⑨ shadow 错误壳（仅入口校验失败 `SHADOW_INVALID_INPUT`；运行时异常 `SHADOW_FAILED`，固定文案、不回显原始错误、不宣称未调用模型；mode 与常量一致；`runShadowReadOnlyTurn(null)` 安全中文；`validateReadOnlyTurnInput` 拒绝 null / 数组 / 原始值 / 函数并抛固定中文 TypeError） |
| `server/tomorrow/turn-shadow-probe.test.mjs` | **24**（Phase2B-2 新增；task-75 时 20 + task-76 修正 +4） | probe 成功安全 report（含 content/rounds/reads/modelCalls/toolCalls；不泄漏 actor / 全量日程 / 原始响应 / usage / reasoning / 密钥；注入契约与首轮 required / 后续 auto / temperature 0 / 只读工具）；工具参数 query/limit 生效且 report 只含工具审计 args；失败码安全透传（`TURN_TOOL_NOT_ALLOWED` / `TURN_TOOL_ARGS_INVALID` / `TURN_READ_FAILED` / `TURN_MODEL_FAILED` / `TURN_REQUIRED_READ_MISSING` / `TURN_MAX_TOOL_ROUNDS`）；非法输入 / 未知键 / input 注入覆盖 / 非法依赖 → `SHADOW_INVALID_INPUT` 且不调用任何依赖、不回显；history 清洗（system/tool/伪字段不进入模型请求或 report）；`input.nowMs` 优先 / 缺省回退 / 系统提示同一时刻；只触碰注入 reader/callModel、不打开真实 SQLite、不改入参；静态边界（probe 仅 node:url + 四个现有模块、无 fs/DB/网络/写依赖、真实依赖仅 CLI 注入、头部手动 / 非生产 / 非 A-B / 64KiB 声明）；CLI spawn：无 key / 门禁各变体 / 配置优先于 stdin / 坏 JSON / 非法字段 / 超 64KiB / import 不执行 main 且无 stderr 警告噪声 |
| **定向合计** | **65** | **loop/tools 与 probe 单元测试全 fake；turn-state 真实 eventStore + 临时 SQLite；无真实 LLM**；turn-state 8 + turn-engine 33 + shadow-probe 24 |

### 8.2 架构 / 全量验证

- **archtest**：**20/20**（`dependencies` 3 + `fiveLayers` 7 + `kernel` 4 + `layerReview` 3 + `p0` 3）；`fiveLayers.mjs` additions **4 个文件**已登记（`readModels/turnState.js` → 3；`turnEngine/tools.js` → 4；`turnEngine/loop.js` → 4；`turnEngine/shadow.js` → 4；**additions size 416**）；`layer-review.json` **416 entries（行）**，evidenceLine = **state 31 / tools 197 / loop 246 / shadow 34**（与源码逐字一致；**无 claimGuard / 探针层登记**）；**Phase2B-2 无 layer additions**（`scripts/turn-shadow-probe.mjs` 不进层图、probe test 不入 runtime 图）。
- **定向测试**：**65/65**（turn-state 8 + turn-engine 33 + shadow-probe 24；loop/tools 与 probe 单元测试全 fake；turn-state 真实 eventStore + 临时 SQLite；无真实 LLM；task-75 / Lead 实测口径）。
- **P5 全量 / build**：**待 Lead 实跑**（未执行 / 待补结果）；当前 manifest **`cases: 5265`**、**`files` 622**；`package.json` `p5TestFiles` **+1**（patterns 628）。
- **计数**：manifest `cases` 由 5241 → **5265**（**+24**：新增 `turn-shadow-probe.test.mjs` 24 tests；其中 task-75 时 20 + task-76 新增 4）；`files` 621 → **622**（+1 新测试文件）；Phase2A 5232/32、Phase2B-1 5241/41 为历史值保留。较 task-60 时点 5200 累计 **+65**（Phase2A +32 + Phase2B-1 +9 + Phase2B-2 +24；另 5187→5200 为 timezone +13）；历史值 5141 / 5144 / 5155 / 5160 / 5177 / 5187 / 5195 / 5200 / 5232 / 5241 保留不覆盖。
- 回归要求（复审 / Lead 实跑口径）：定向 **65/65**、archtest **20/20**、P5 全量 / build；保持 `data/app.sqlite` 不写入（测试隔离 / 不读写生产 DB）；无真实 LLM / 网络调用（单元测试全 fake；CLI 真实模型仅显式配置）；不返回用户路径；不回归 Phase1.5B 时区 / CAS / 写路径、Phase2A 只读行为与 Phase2B-1 严格性 / shadow。
- 文档 Agent 已核对：manifest `cases=5265`、`files` 622；测试声明数 `turn-state` **8** / `turn-engine` **33** / `turn-shadow-probe` **24**；archtest 5 文件共 **20** test；`fiveLayers` additions size **416**；`layer-review` 416 entries；evidenceLine 与源码导出行一致（state31 / tools197 / loop246 / shadow34）；**未运行测试、未声称通过复审**；定向 65/65、archtest 20/20 为 task-75 / Lead 实测口径；P5 全量 / build 待 Lead 实跑。

## 9. Phase 2B-2：手动只读 shadow 探针 CLI（task-74 / task-75 / task-76 修正 / task-77 终校；staged，未提交，待复审 / 验证）

> **范围**：新增 `scripts/turn-shadow-probe.mjs`（手动 CLI 探针）+ `server/tomorrow/turn-shadow-probe.test.mjs`（**24 tests**：task-75 时 20 + task-76 修正新增 4；历史 20 保留）；`package.json` `p5TestFiles` +1（patterns 628）；`scripts/p5-manifest.json` `files`/`hashes` 新增该测试（`cases` 5241→**5265**；task-75 时 5261，task-76 **+4**；`files` 621→**622**，+1 新测试文件）。**无 layer additions**（scripts 不进层图、test 不入 runtime 图；additions 仍 4 文件 / size 416；layer-review 仍 416 entries / evidenceLine state31 / tools197 / loop246 / shadow34）。**不是生产 shadow hook、不是自动 A/B 对比 / 自动评测、不是默认启动、不接聊天 / 路由 / UI / reply、不返回用户路径；生产代码不得 import / 调用本文件；`content` 不是用户可见回复、也不代表已生效动作。** **无 claimGuard**（同 §6.1 已撤回）。

### 9.1 定位 / 只读边界 / 依赖 / CLI main 诊断静默窗口

- **手动探针**：仅供开发 / 人工临时验证 Phase2B-1 只读 Turn Engine + shadow 薄入口；**非生产 shadow hook、非自动 A/B 对比 / 自动评测、非默认启动、不参与 / 不代替任何自动对比；不接生产聊天 / 路由 / UI / reply，不把 `content` 当用户可见回复或已生效动作；生产代码不得 import / 调用**。
- **只读数据层来自引擎**：模型唯一可用工具是 `get_calendar_state`（loop allowlist）；探针自身不写业务、不写文件、不写 DB。唯一读取依赖 `readTurnScheduleState` → `eventStore.listScheduleEvents` 每次新鲜查询当前 actor 日程；**其调用链既有 `eventStore` ensure（`ensureSqlite`/`connect`）在首次访问时可能创建 / 初始化 `STORE_DATA_DIR` 下的空库 / 表**——因此**只应对临时隔离 `STORE_DATA_DIR`（或已初始化的隔离副本）运行，不要指向真实 / 生产 `data/app.sqlite`；第一次 ensure 可能初始化空库**。读取到的日程只作为工具结果回填给模型，**不打印、不落盘**。
- **静态依赖 / 懒加载**：静态 `import` 仅 `node:url`；业务模块按需动态 import 现有 `turnEngine/loop.js`、`turnEngine/shadow.js`、`lib/llm.js`、`readModels/turnState.js`。导出函数 `runTurnShadowProbe` **只使用调用方注入的 `callModel` / `readScheduleState`**（测试全 fake，不触网、不读 DB）；**只有 CLI main 才注入真实 `lib/llm.complete` / `readTurnScheduleState`**；真实依赖只在配置检查 + 输入校验都通过后才加载。CLI 直接执行只由 `import.meta.url` 守卫触发；被 import 时不读 stdin、不写文件、不读 DB、不退出进程。
- **CLI main 诊断静默窗口（task-76 最终；替代 task-75 的“import 处临时静默”）**：
  - 导出 `withCliEmitWarningSilenced(run)`：**仅**临时把 `process.emitWarning` 置为 no-op，不触碰 `console.*`；`await run()`，`finally` 无条件恢复（成功 / 抛错都恢复）。
  - 导出 `withCliConsoleSilenced(run)`：**仅**临时静默 `console.error` / `console.warn` / `console.log`，不触碰 `process.emitWarning`；`await run()`，`finally` 无条件恢复（成功 / 抛错都恢复）。
  - **两者只在 CLI main 窗口使用**：外层 `withCliEmitWarningSilenced` 包住核心 / 真实依赖动态 import 与执行窗口（Node 24 对无 `"type":"module"` 的 `.js` 懒加载 warning 不落 stderr）；内层 `withCliConsoleSilenced` 包住「真实依赖加载 + `runTurnShadowProbe` 真实 `complete` 调用」窗口（`lib/llm.js` 的 `[llm] ...` provider 诊断不落 stderr / stdout）。窗口结束恢复原函数后，才统一写固定 stderr 或安全 stdout report。
  - **导出函数 `runTurnShadowProbe` 本身不静默任何 `process.emitWarning` / `console.*`**（`loadProbeCore` / `loadRealProbeDeps` 也不再在内部替换）：调用期间原函数保持不变；**不吞调用方 / 并发的 warning 或 console 输出**；自定义并发 warning 事件仍送达监听器并照常输出到 stderr。仅 CLI main 使用上述窗口。
- **探针不是生产安全边界**：脚本只是手动探针；只读仍依赖引擎 allowlist（仅 `get_calendar_state`）/ 无写工具 / 无写函数 / 依赖注入 / 静态无写入口；**不把 system prompt、任何文本检测或探针脚本当作安全边界**；**无 claimGuard / 无内容检测**。

### 9.2 环境门禁 / stdin / 退出码 / stderr（task-76 最终口径）

| 项 | 最终口径（按实际代码） |
|---|---|
| **配置门禁** | 需同时满足：`DEEPSEEK_API_KEY` 以 `sk-` 开头（与 `lib/llm.js` `hasKey()` 同口径）**且** `REAL_MODEL_ENABLED === '1'`；否则输出固定 `TURN_SHADOW_PROBE_ERRORS.CONFIG` 到 stderr、**exit 2**、stdout 空。**该检查最先执行**：不加载业务模块、不读 stdin、不碰 DB、不调模型；配置错误优先于 stdin 解析；**不静默回落 mock**（无 key 时 `complete` 会回落 mock，故探针直接拒绝）。加载真实依赖后用真实 `hasKey()` + `REAL_MODEL_ENABLED === '1'` 再复核。 |
| **stdin 大小** | 流式按字节计数，**≤ 64KiB（65536 bytes）**；超限立即中止（不整段读入），固定 `TURN_SHADOW_PROBE_ERRORS.STDIN_TOO_LARGE` + **exit 2**、stdout 空、不回显输入、不建库、不调模型。 |
| **stdin 形状** | 单个 JSON 对象（允许 UTF-8 BOM）；仅允许顶层键 **`actor` / `text` / `history` / `nowMs`**，未知顶层键拒绝（`callModel` / `readScheduleState` / `maxToolRounds` 等注入覆盖键一律拒绝）。`actor` 须非空字符串且 **≤256 字符**；`text` 须非空字符串；`history` / `nowMs` 语义交给 `loop.validateReadOnlyTurnInput` 严格校验。坏 JSON / 空或仅空白 / 数组 / null / 字符串 / 数字 / 布尔 / 多对象拼接 / 未知键 / 非法字段 → 固定 `TURN_SHADOW_PROBE_ERRORS.INPUT` + **exit 2**、stdout 空、不回显、不建库、不进入模型。 |
| **真实 provider 失败 / 重试 / 超时 / circuit** | `lib/llm.js` 用 `console.error` / `console.warn` 输出的 `[llm] ...` 原始诊断（可能含 `fetch failed` / 请求形状 / 错误摘要等）**只在 CLI main 的「真实依赖加载 + 真实 complete 调用」窗口内被 `withCliConsoleSilenced` 临时静默，绝不落到 stderr**；stdout 仍只输出**单行安全 report**（provider 失败通常为 `{probeVersion:1, mode:'shadow', readOnly:true, ok:false, code:'TURN_MODEL_FAILED', message:'模型响应 ok 非法（仅 undefined 或 true 可继续），未完成本轮回答。', rounds:0, reads:0, modelCalls:1}`），**exit 0、stderr 为空**；不泄漏 `[llm]` / `fetch failed` / `provider error` / timeout / `ECONNREFUSED` / `ECONNRESET` / `UND_ERR` / `transport` / `circuit` / 本地端口 / actor / text / key / 日程 / `events` / `content` / `toolCalls`；发生在任何工具调用 / 读取之前，不建 `STORE_DATA_DIR`。 |
| **退出码** | **0 = 只要产出 report 即 exit 0**（stdout 一行 JSON；**包括 `report.ok === false` 的所有业务失败**：模型失败 / provider 失败 / `TURN_*` / `SHADOW_FAILED` 等，均以 stdout report 为准）；**2 = 未产出 report 的早退 / 失败**：配置缺失 / 输入非法（含 `SHADOW_INVALID_INPUT`）/ stdin 超限 / 核心或真实依赖加载失败 / 探针抛出 / 外层兜底等（stderr 固定文案、stdout 为空）。 |
| **stderr 安全** | 早退 / exit 2 仅固定常量（`TURN_SHADOW_PROBE_ERRORS.CONFIG` / `INPUT` / `STDIN_TOO_LARGE` / `FAILED`）；**provider / 模型失败产生 report 时 stderr 为空（`[llm]` 诊断被 CLI main 窗口静默）**；任何情况下不回显 stdin / actor / text / 密钥 / 原始异常 / 堆栈 / 全量日程；exit 2 时 stdout 为空。 |

> **旧口径说明（历史，已删除）**：task-75 文档中“stderr 可能附 lib 诊断 / 仅动态 import 处临时静默 `emitWarning`”的说法已由 task-76 修正并由 task-77 终校替换为上述 CLI main 双窗口 + provider 失败 stderr 空、report exit 0 口径。

### 9.3 输入 / report 契约

- **调用形状**：`runTurnShadowProbe(input = {}, deps = {})`：`input` 为 `{actor, text, history?, nowMs?}`；`deps` 为 `{callModel, readScheduleState, nowMs?}`（不读 env / 文件 / DB / 网络，纯注入；**不修改 process.emitWarning / console.***）。`input.nowMs` 优先于注入 `deps.nowMs`；缺省回退注入 `nowMs`（再缺省 `Date.now()`）；系统提示使用同一时刻。`input` 只从白名单 4 键构建 loop options，绝不展开其余键，注入依赖 / 上限不能被 input 覆盖。`history` 由 loop 清洗（仅最近 12 条 user/assistant 纯文本，剥 `tool_calls` / system / tool / 其它字段）。
- **返回**：Promise<安全 report>，不抛异常；流程 = `validateReadOnlyTurnInput` 预校验（失败 → 仅 base 的 `SHADOW_INVALID_INPUT` 安全 report，不调用任何依赖）→ `shadow.runShadowReadOnlyTurn`（内部再校验并转调 loop）→ 白名单投影。
- **成功 report（精确键）**：`{ probeVersion:1, mode:'shadow', readOnly:true, ok:true, content, rounds, reads, modelCalls, toolCalls }`；`toolCalls` 仅审计白名单 `{name, args, ok}`（`name` string、`args` 普通对象浅拷贝、`ok === true` boolean），不是全量工具读取快照；计数经 `safeCount` 非负整数归一。
- **业务失败 report**：`{ probeVersion:1, mode:'shadow', readOnly:true, ok:false, code, message, rounds, reads, modelCalls }`；无 `content` / `toolCalls`；`code` / `message` 来自 loop / shadow 的安全失败码与固定安全文案（`TURN_TOOL_NOT_ALLOWED` / `TURN_TOOL_ARGS_INVALID` / `TURN_READ_FAILED` / `TURN_MODEL_FAILED` / `TURN_REQUIRED_READ_MISSING` / `TURN_MAX_TOOL_ROUNDS` / `SHADOW_FAILED`；provider 失败典型为 `TURN_MODEL_FAILED` + 固定安全文案），**不回显原始异常 / provider 原始 message / DB 路径 / 密钥**。
- **安全 report 不包含**：`actor`、全量日程状态 / `events` / 工具读取快照、原始模型响应 / `usage` / `reasoning` / 密钥、原始异常 / 堆栈 / 入参 / provider 诊断 / 本地端口。report 不返回用户路径，仅离线人工核对；`content` 不是生产回复。
- **失败 shell**：`runTurnShadowProbe` 非法输入 → base + `ok:false, code:'SHADOW_INVALID_INPUT', message:'shadow 探针入参无效，未调用模型或读取日程，未执行任何写入。'`（无 content / toolCalls / rounds）；核心加载失败 / shadow 抛出 / 意外异常 → `SHADOW_FAILED` 固定安全文案（作为 report 由 CLI 输出时 exit 0）；CLI 在产出 report 之前的加载 / 外层失败 → stderr `FAILED` + exit 2（无 stdout report）；CLI 的 `SHADOW_INVALID_INPUT` → stderr `INPUT` + exit 2；provider / 模型失败产生 report → stdout 安全 report + **exit 0 / stderr 空**。

### 9.4 测试与 counts

- **`server/tomorrow/turn-shadow-probe.test.mjs` 24 tests**（task-75 时 20 + **task-76 新增 4**）：
  - **基础 20（task-75）**：成功只读一轮安全 report（无 actor / 日程 / 原始响应泄漏，注入契约 / 首轮 required / 后续 auto / temperature 0 / 单一只读工具）；工具 query/limit 生效且 report 仅审计 args；业务失败安全透传（`TURN_TOOL_NOT_ALLOWED` / `TURN_TOOL_ARGS_INVALID` / `TURN_READ_FAILED` / `TURN_MODEL_FAILED` / `TURN_REQUIRED_READ_MISSING` / `TURN_MAX_TOOL_ROUNDS`）；非法输入 / 未知键 / 注入覆盖 / 非法依赖 → `SHADOW_INVALID_INPUT` 0 依赖、不回显；history 清洗；`input.nowMs` 优先 / 回退 / 系统提示同刻；仅触碰注入依赖、不打开真实 SQLite、不修改入参；静态边界（仅 `node:url` + 四个现有模块、无 fs/DB/网络/写依赖、真实依赖仅 CLI 注入、头部手动 / 非生产 / 非 A-B / 64KiB 声明）；CLI spawn：无 key、key/开关各变体、配置错误优先于 stdin、坏 JSON / 空 / 数组 / 非对象 / 未知键 / 非法字段、超 64KiB、import 不执行 main 且无 stderr 警告噪声。
  - **新增 4（task-76 修正）**：① **真实 provider 失败 CLI**（本地不可达端口、`LLM_RETRY_DELAYS_MS=0`、`LLM_COMPLETE_TIMEOUT_MS=1500`）→ **exit 0、stderr 为空**、stdout 单行安全 report（`ok:false, code:'TURN_MODEL_FAILED'` 固定文案、`rounds:0, reads:0, modelCalls:1`、无 content/toolCalls/actor）；合并输出不含 `[llm]` / `fetch failed` / `provider error` / timeout / `ECONNREFUSED` / `ECONNRESET` / `UND_ERR` / request / circuit / 本地端口 / actor / text / key / 日程 / `"events"`；不建 `STORE_DATA_DIR`；② `withCliEmitWarningSilenced` 仅静默 `emitWarning`、成功 / 抛错都恢复、不动 `console.*`；③ `withCliConsoleSilenced` 仅静默 `console.error/warn/log`、成功 / 抛错都恢复、不动 `emitWarning`；④ 导出 `runTurnShadowProbe` **不吞并发 warning / console**：调用期间 `process.emitWarning` / `console.*` 原函数不变、自定义 warning 事件仍送达且照常输出到 stderr、调用前后 identity 不变。
- **counts**：shadow-probe **24** + turn-engine **33** + turn-state **8** = 定向 **65/65**；archtest **20/20**（实测）；manifest **5265 cases / 622 files**（5261→5265 **+4**，files **622** 不变；Phase2B-2 总计 5241→5265 +24、files 621→622 +1）；`package.json` `p5TestFiles` +1（patterns 628）；additions **4 文件 / size 416**（**无 layer additions**）；layer-review **416 entries（行）**，evidenceLine **state31 / tools197 / loop246 / shadow34**；P5 全量 / build 待 Lead 实跑（待补结果）；HEAD **`1e0c6985`**（Phase2B-1 已合入）；Phase2B-2 工作树 staged、未提交、待复审（不写成已通过复审 / 已提交 / 已上线）；**历史值 5261 / 61 / 20（task-75 当时）与 5241 / 41 / 33（Phase2B-1 当时）、5232 / 32（Phase2A 当时）保留**。
