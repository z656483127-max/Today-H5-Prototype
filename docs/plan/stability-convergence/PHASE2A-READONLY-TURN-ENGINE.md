# Phase 2A — 只读 Turn Engine 契约 / 边界 / 验证口径

> 文档：`task-63`（Phase2A 只读验证文档；按 task-62 / task-63 最终实现校正）。只写 `docs/plan/stability-convergence/**`；不改代码 / package / manifest / test，不提交。
>
> 代码基线：HEAD **`4aebab83`**（Phase1.5B 时区持久化 061 最终实现已合入）；当前工作树**未提交（staged，待复审）**：新增 `readModels/turnState.js`、`turnEngine/tools.js`、`turnEngine/loop.js`、`turn-state.test.mjs`、`turn-engine.test.mjs` + 测试 / 架构登记（`package.json`、`scripts/p5-manifest.json`、`archtest/fiveLayers.mjs`、`archtest/layer-review.json`）。**Phase2A 仍待复审，不写成已通过复审或已提交。**
>
> 文档状态：**已实现，待复审 / 验证**。定向测试 32/32、archtest 20/20 为 task-63 提供口径（文档 Agent 未运行）；P5 全量待 Lead 实跑。

## 1. 目标与范围

**Phase 2A = 只读日程垂直切片的最小 Turn Engine 验证**：用确定性代码把“模型只能只读读取当前账号日程状态、首轮必须先读、不能写入”做成可单测的小闭环，为 Phase 2B shadow / 受控接入提供契约与安全边界。

**在范围内**

- L3 只读读取模型 `readModels/turnState.js`：从真实 `eventStore.listScheduleEvents` 新鲜读取当前 actor 的活跃日程快照。
- L4 只读工具层 `turnEngine/tools.js`：唯一 allowlist 工具 `get_calendar_state` + 严格参数校验 + 安全字段投影 + 只读失败码。
- L4 最小原生 tool-call 循环 `turnEngine/loop.js`：`required` 首轮强制读 → `auto` 后续轮 → 回填 tool 结果 → 最终回答；轮数 / 单轮调用数 / 历史 / 依赖全部有界。
- 对应测试与架构登记：`turn-state.test.mjs`、`turn-engine.test.mjs`；`fiveLayers.mjs` additions 3 文件、`layer-review.json` 3 entries、`package.json` / `scripts/p5-manifest.json` 测试登记。

**明确不在范围内（不要写成已做）**

- **未接入生产聊天 / 路由 / chat/reply**；未接 `lib/tools` runner、未创建任何新 HTTP 路由或 UI。
- **不调真实 LLM**：`callModel` 全部依赖注入，测试全为 fake；无模型 SDK / 网络调用。
- **不开放任何真实写入**：没有 create / update / delete / set reminder / task / memory 写工具或写函数；不调用写 store / kernel / ledger / 通知 / 提醒投递。
- **不改 `data/app.sqlite`**：只读 `listScheduleEvents` 查询；测试使用独立临时库 / fake，不触碰生产数据。
- 不含任务、记忆、提醒投递、流式输出、多用户其他域；不含生产多轮会话状态持久化。
- **真实 LLM E2E / 真实聊天未做**；下一步为 **Phase 2B shadow / 受控接入**（需另行实现与复审）。

## 2. 文件 / 层级 / 登记

| 文件 | 层级 | 角色 | 关键导出 / 证据位置 |
|---|---|---|---|
| `server/tomorrow/readModels/turnState.js` | **L3** | 只读日程状态读取模型（真实 eventStore 快照投影，无缓存 / 无写） | `readTurnScheduleState`（`:31`）；`layer-review` evidenceLine **31** |
| `server/tomorrow/turnEngine/tools.js` | **L4** | 只读工具层：唯一 allowlist `get_calendar_state`、参数 schema / 校验、字段白名单、只读失败码 | `executeReadOnlyTurnTool`（`:187`）、`parseTurnReadToolArgs`、`TURN_READ_TOOLS`；evidenceLine **187** |
| `server/tomorrow/turnEngine/loop.js` | **L4** | 最小只读原生 tool-call 循环：强制首读、tool 回填、失败 fail-closed、历史 / 轮数有界 | `runReadOnlyTurn`（`:168`）、`buildTurnSystemPrompt`；evidenceLine **168** |
| `server/tomorrow/turn-state.test.mjs` | 测试 | L3 读取模型测试（8 个 test） | `turn-state.test.mjs` 8 |
| `server/tomorrow/turn-engine.test.mjs` | 测试 | tools + loop + prompt + 静态依赖边界测试（24 个 test） | `turn-engine.test.mjs` 24 |

- `server/tomorrow/archtest/fiveLayers.mjs`：`additions.set` 登记上述 **3 个文件**（`readModels/turnState.js` → 3；`turnEngine/tools.js` → 4；`turnEngine/loop.js` → 4）。
- `server/tomorrow/archtest/layer-review.json`：追加 3 条 review entry，`evidenceLine` 分别为 **state 31 / tools 187 / loop 168**（与源码导出行逐字对齐）。
- `package.json` 的 `p5TestFiles` 与 `scripts/p5-manifest.json` 的 `files` / `hashes` 均新增 `turn-state.test.mjs`、`turn-engine.test.mjs`；manifest 当前 **`cases: 5232`**、**`files` 621**。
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

1. **allowlist 先于一切**：名称不是 `get_calendar_state`（未知 / 写工具名 / 空白 / 非字符串）→ `{ok:false, code:'TURN_TOOL_NOT_ALLOWED'}`，**0 读取**、不解析参数、不执行。
2. **参数校验**：非法 → `{ok:false, code:'TURN_TOOL_ARGS_INVALID'}`，**0 读取**。
3. 仅合法后才调用注入的 `readScheduleState(actor, { nowMs, limit: 50 })`；**每次工具执行新鲜读取，不缓存**；固定向上游要 50 条（`TURN_READ_MAX_LIMIT`），再在本层做 query 过滤与最终 `limit` 截断。
4. 读取抛错 / 返回非对象 / `ok !== true` / `events` 非数组 → `{ok:false, code:'TURN_READ_FAILED', message:'读取当前日程状态失败。'}`（固定安全文案，不泄露原始异常 / 路径 / 空数据猜测）；空日程 `events: []` 是合法读取。
5. 成功返回：`{ok:true, events, returned, hasMore, readAt, timeZone}`：
   - `events` 仅 `TURN_EVENT_FIELDS` 白名单字段（`id/title/start/end/allDay/timeZone/repeat/reminders/version/updatedAt`）；内部字段剥离。
   - `hasMore = matched.length > parsed.limit || snapshot.hasMore === true`（被 limit 截断，或上游 50 条快照本身被截断）；`returned = events.length`。
   - `readAt` / `timeZone` 缺失时安全回退为 `new Date(nowMs).toISOString()` / `'Asia/Shanghai'`。
- 仅当**注入上下文本身非法**（缺 `readScheduleState`、`actor` 为 null/undefined、`nowMs` 非有限 / 非法时间）才抛 `TypeError`（编程错误，不是模型可触发路径）。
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
runReadOnlyTurn({
  actor, text, history = [], nowMs = Date.now(),
  callModel, readScheduleState,
  maxToolRounds = 4, maxToolCallsPerRound = 3, maxHistory = 12,
})
```

### 5.1 依赖注入与模块边界

- `callModel`、`readScheduleState` **全部由调用方注入**；`loop.js` 只 `import` 同层 `./tools.js`，**不 import** `lib/llm` / `fs` / db / 网络 / `readModels` / 写入口；无 `require` / 动态 import / re-export。
- `tools.js` **零 import**；三模块均无 `process.env` 开关、无缓存、无写函数、无写动词命名导出。
- 静态测试验证导出的运行时面固定、只读工具 allowlist 只有 `get_calendar_state`、无写工具名。

### 5.2 入参校验（编程错误 → `TypeError`，不调用任何依赖）

- `actor` 为 null/undefined；`text` 非字符串或 trim 后为空；`callModel` / `readScheduleState` 非函数；`nowMs` 非有限 / 非法时间；`maxToolRounds` / `maxToolCallsPerRound` 非正整数；`maxHistory` 非非负整数；`history`（非 undefined/null 时）非数组 → 抛 `TypeError`。
- `history` 只接受 `{role:'user'|'assistant', content:string（trim 后非空）}`；`system` / `developer` / `tool`、非字符串 / 数组 content、空内容、非对象项一律丢弃；只取最近 `maxHistory`（默认 **12**）条并重建为仅 `{role, content}` 新对象，**剥离调用方塞入的 `tool_calls` / `tool_call_id` / `name` 等全部字段**。
- 当前用户 `text` 永远排在 messages 最后。

### 5.3 模型请求 / 响应契约

- 每次调用 `callModel({ messages, tools: TURN_READ_TOOLS, toolChoice, temperature: 0 })`：
  - **首次（`modelCalls === 0`）`toolChoice: 'required'`**，强制先调用 `get_calendar_state`；
  - 之后每次 `toolChoice: 'auto'`（仍带同一 tools，允许继续按需读取）；`temperature` 始终 0。
  - `messages` 为当次快照：`[system, ...最近合法 history(user/assistant 纯文本), user(text), (assistant 带原始 tool_calls, role:'tool' 回填)...]`；调用方修改收到数组不影响内部状态。
- 模型响应：`{ ok?, content?, toolCalls: Array<{id, type:'function', function:{name, arguments}}> }`：
  - `ok === false` / 抛错或 reject / 非对象 / 数组 / 缺 `toolCalls` 数组 → **`TURN_MODEL_FAILED`**。
  - `toolCalls` 非空：先检查轮数 / 单轮调用数，再整批 ① 名称 allowlist → ② envelope（`function.name` 非空 string、`id` 非空 string、`type` 缺省按 `function`、给出则必须 `'function'`；重复 id 不阻断、`arguments` 可为 JSON 字符串或已解析普通对象/undefined）→ ③ 参数严格校验（与 tools 层同一 `parseTurnReadToolArgs`）。
  - `toolCalls` 为空：若尚未成功读取（`reads === 0` 或 `rounds === 0`）→ **`TURN_REQUIRED_READ_MISSING`**（模型直接作答 / 自称已读取 / 自称已写入都不算读取）；若已至少成功读一轮且 `content` 为非空字符串 → 成功最终回答；空 / 非字符串 content → `TURN_MODEL_FAILED`。
- **整批全有或全无**：某轮任一调用未知/写工具 → 整批 **0 读取**、`TURN_TOOL_NOT_ALLOWED`、不再调模型；任一参数非法 → 整批 0 读取、`TURN_TOOL_ARGS_INVALID`、不再调模型；任一读取失败 → `TURN_READ_FAILED` 立即停止、不再调模型、失败不返回 `content`。
- 成功执行时：`assistant` 消息回填 `{role:'assistant', content: string|null, tool_calls: rawToolCalls}`（**原文同一数组引用**，不重建 / 不归一）；每个调用回填 `{role:'tool', tool_call_id: rawCall.id, content: JSON.stringify(result)}`；**每次调用都新鲜调用 `readScheduleState`**（不缓存，多轮多调用各自读取最新状态）。

### 5.4 轮数 / 调用数上限

- 默认 `maxToolRounds = 4`（工具执行轮上限）、`maxToolCallsPerRound = 3`（单轮调用上限）、`maxHistory = 12`。
- `rounds` = 已派发执行的工具轮数（含读取失败的那一轮）；`reads` = 成功完成的只读读取次数；`modelCalls` = 实际模型调用次数（发起前自增，抛错也计入）。
- 总模型调用数 `<= maxToolRounds + 1`（每轮工具响应后一次 + 至多一次最终回答）；总工具执行数 `<= maxToolRounds * maxToolCallsPerRound`（默认最多 12 次读取 / 5 次模型调用）。
- 单轮 `toolCalls.length > maxToolCallsPerRound` → **`TURN_MAX_TOOL_ROUNDS`**（该批不读、不再调模型）；已用满 `maxToolRounds` 轮后模型仍要工具 → **`TURN_MAX_TOOL_ROUNDS`**（该批不读、不再调模型）。
- 恰好用满 `maxToolRounds` 轮读取后，仍允许下一次模型调用给出最终回答；若该次仍要求工具 → `TURN_MAX_TOOL_ROUNDS`；自定义上限生效。

### 5.5 系统 prompt（`buildTurnSystemPrompt(nowMs)`）

纯函数；非法 `nowMs` 抛 `TypeError`。包含：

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

## 6. 安全边界与已知限制（如实列出）

### 6.1 确定性只读保障

- 唯一工具 allowlist 只有 `get_calendar_state`；无任何写工具 / 写函数 / 写 entry import；静态测试锁定 `tools.js` 零 import、`loop.js` 仅 `./tools.js`，排除 fs / db / 网络 / LLM / `readModels` / 写入口。
- 名称 allowlist、参数、envelope、轮数 / 调用数校验均在读取前完成；任何非法整批 0 读取；读取失败 fail-closed、不猜数据。
- `actor` / `nowMs` 只来自调用方注入上下文，模型 args / history / text 不能覆盖；`history` 清洗剥离 `tool_calls` / `system` / `tool` 等，防伪造工具回填。
- 每次工具调用新鲜读取真实 eventStore；无缓存、无快照共享、无写库、不改 `data/app.sqlite`。
- L3/L4 不经过 kernel / ledger / effect / 写路径；Phase2A 与 Phase1.5B 写路径无耦合。

### 6.2 范围与功能边界

- **只读日程**：不覆盖任务（task_create 等）、记忆、提醒投递 / 通知、流式响应、多用户其他域、会话状态持久化；不实现任何写操作。
- **未接入生产聊天 / 路由**；不调真实 LLM；**真实 LLM E2E / 真实聊天未做**；当前只是可单测的核心模块 + 注入式循环。
- **首轮强制读**：首次 `callModel` 始终 `toolChoice:'required'`；若模型首轮没有工具调用（即使文本声称已读 / 已写）→ `TURN_REQUIRED_READ_MISSING`，0 读取、不再调模型。
- 只读模式遇到写入请求：system prompt 要求明确告知“当前只读验证模式不能修改”；确定性工具面也不存在任何写能力；不把模型口头承诺当写证据。
- **分页 / 查询限制**：tools 固定向上游读取前 50 条（`limit:50`）再过滤 / 截断；`query` 只对这批快照按 title 子串（不区分大小写）过滤。上游超过 50 条时 `snapshot.hasMore=true` → 工具 `hasMore=true`（结果可能不完整）；**query 不保证覆盖 50 条之后的匹配项**，模型应如实说明不完整、不猜测。
- `turnState` 的 `nowMs` 仅用于 `readAt`；不对日程做 now 过滤 / 未来窗口过滤；返回所有当前未软删日程（受 limit 截断），是否过去/未来由模型依据 prompt 当前时间判断。
- **时区口径**：`readTurnScheduleState` 顶层 `timeZone` 固定 `Asia/Shanghai`（读取 / 日历口径，不是事件时区）；每条 event 自带 `timeZone`；不在此层做时区换算 / 多时区重复 / dayKey 计算；与 Phase1.5B 的 rrule/dayKey/range 上海口径一致。
- owner 隔离 / 软删 / start ASC 排序沿用 `eventStore.listScheduleEvents`；demo owner 口径沿用 eventStore（`owner_id IS NULL` 等既有规则），非新增逻辑；`actor` 非空校验用于 fail-closed 防止缺失 actor 读 demo 行。
- `loop` 对非法编程入参抛 `TypeError`；`tools` 仅上下文非法抛 `TypeError`；模型 / 工具预期内失败返回 `{ok:false, code, message}`，不抛异常。

### 6.3 后续 / 待复审

- **仍待复审 / 待验证**：不写成已通过复审、已提交或已上线；P5 全量待 Lead 实跑。
- **Phase 2B 下一步**：shadow / 受控接入（真实聊天接线前的受控验证；真实 LLM E2E / 真实聊天 / 写能力等不在 Phase2A）。
- Phase2A 不改变 Phase1.5B 的 timeZone / 061 / CAS / B1/B2/B3 口径；也不新增 dual-track 表或迁移。

## 7. 验证口径与测试

### 7.1 测试文件 / 用例数

| 文件 | 用例数 | 覆盖 |
|---|---|---|
| `server/tomorrow/turn-state.test.mjs` | **8** | 空库默认参数；两 owner 隔离 + soft-delete 过滤 + `start ASC` + 紧凑字段 + 零写入；新鲜读取（更新 / 排序 / 软删立即反映、返回副本）；`limit` / `hasMore` 用 `limit+1` 探测（含恰好等于总数、51 条只返前 50 且 `hasMore=true`）；默认 / 上限 50 与 `limit=51` 被拒；非法 limit（不 clamp、不读库）与合法边界；非法 actor / nowMs 显式抛错；SQLite 读错原样上抛不吞、入参校验先于读库 |
| `server/tomorrow/turn-engine.test.mjs` | **24** | tools：唯一冻结 schema、allowlist、参数校验、query / limit 边界、白名单投影、`hasMore` 语义、写 / 未知工具 0 读取、读取失败 fail-closed、空日程合法；loop：首轮 required → tool 回填 → auto 回答、多轮多调用新鲜读取、未读即答 / 自称已写拒绝、写工具整批 0 读、坏参数整批 0 读、读失败不猜、模型失败 / 空回答、轮数 4 / 单轮 3 上限与 4×3=12 / 5 次模型调用上界、用满轮后仍可最终回答、历史仅最近 12 条 user/assistant 纯文本并剥 tool_calls/system/tool、actor/nowMs 不可被模型覆盖、入参非法 TypeError、系统 prompt 内容、静态零外部依赖、envelope 宽容仅非安全字段、空日程读取后可答 |
| **定向合计** | **32** | 全 fake（fake `callModel` / fake `readScheduleState` / 临时库）；**无真实 LLM** |

### 7.2 架构 / 全量验证

- **archtest**：20/20（`dependencies` 3 + `fiveLayers` 7 + `kernel` 4 + `layerReview` 3 + `p0` 3）；`fiveLayers.mjs` additions 3 文件已登记；`layer-review.json` 3 entries evidenceLine = state 31 / tools 187 / loop 168（与源码逐字一致）。
- **定向测试**：32/32（task-63 提供口径；文档 Agent 未运行测试）。
- **P5 全量**：**待 Lead 实跑**（未执行）；当前 manifest **`cases: 5232`**、**`files` 621**。
- **计数**：manifest `cases` 由 5200 → **5232**（**+32**：turn-state 8 + turn-engine 24）；`files` **621**（新增 2 个 test 文件）；历史值 5141 / 5144 / 5155 / 5160 / 5177 / 5187 / 5195 / 5200 保留不覆盖。
- 回归要求（复审 / Lead 实跑口径）：定向 32/32、archtest 20/20、P5 全量；保持 `data/app.sqlite` 不写入（测试隔离）；无真实 LLM / 网络调用；不回归 Phase1.5B 时区 / CAS / 写路径。
- 文档 Agent 已核对：manifest `cases=5232`、`files` 621；测试声明数 `turn-state` 8 / `turn-engine` 24；archtest 5 文件共 20 test；`layer-review` evidenceLine 与源码导出行一致；**未运行测试、未声称通过复审**。
