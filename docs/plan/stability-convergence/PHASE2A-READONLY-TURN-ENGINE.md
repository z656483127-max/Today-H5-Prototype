# Phase 2A / 2B-1 / 2B-2 / 2C-1 — 只读 Turn Engine（日程 + 任务）、shadow 入口与手动探针契约 / 边界 / 验证口径

> 文档：`task-63`（Phase2A 只读验证文档；按 task-62 / task-63 实现校正）+ `task-73`（Phase2B-1 最终收敛：严格性加固 + shadow 薄入口，**不含 claimGuard**）+ `task-75` / `task-77`（Phase2B-2：手动只读 shadow 探针 CLI，非生产）+ **`task-80` / `task-82`（Phase2C-1：只读任务域 `turnEngine/taskState.js` + 第二只读工具 `get_task_state` + 两 reader 必填 / loop·shadow·probe 适配；task-81 加固：taskState 脏 id 标量规则 + 已有源码静态只读边界）** + **`task-86` / `task-87`（Phase2C-2 回归 / 真实模型验收补充记录，非 CI）** + **`task-84`（Phase2C-2：两域强制先读——`scheduleRead && taskRead`、缺域对象 `toolChoice` 强制补读、只读一域 final→`TURN_REQUIRED_READ_MISSING`、失败码仍 6、最终回答无内容检测；按 task-83 实现）**。只写 `docs/plan/stability-convergence/**`；不改代码 / package / manifest / test，不提交。
>
> 代码基线：HEAD **`e2a2b294`**（task-85 本地 mock E2E 已合入；Phase2C-2 已随 `3d5a9420` 合入；此前 task-81 加固 `0ed08911`、Phase2C-1 `0e80a2a2`、Phase2B-2 `6c91f398`、Phase2B-1 `1e0c6985`、Phase2A `f9ca8e68` 合入）；**task-87 已随 `04ea56de` 合入；当前工作树仅 docs task-93（Phase2C-3 真实模型验收补充记录）未提交、待复审；Phase2C-3 已随 `e2a2b294` 合入（待复审 / 验证）**；**无代码 / manifest / test 改动；计数仍 100/100（state8 + taskState13 + engine50 + probe29）、manifest 5300/623、files 623、patterns 629、additions 5/417、layer-review 417 entries、evidence state31/tools281/loop310/taskState69/shadow34 不变**；无 claimGuard；无生产接入。
>
> 文档状态：**Phase2A 已随 `f9ca8e68`、Phase2B-1 已随 `1e0c6985`、Phase2B-2 已随 `6c91f398`、Phase2C-1 已随 `0e80a2a2`、task-81 加固已随 `0ed08911` 合入、Phase2C-2 已随 `3d5a9420` 合入、task-85 本地 mock E2E 已随 `994e8e04` 合入（均待复审 / 验证）；task-87 已随 `04ea56de` 合入；当前工作树仅 docs task-93（Phase2C-3 真实模型验收补充记录）未提交、待复审；Phase2C-3 已随 `e2a2b294` 合入（待复审 / 验证）**。定向测试 **100/100**（turn-state **8** + turn-task-state **13** + turn-engine **50** + turn-shadow-probe **29**；含 task-85 本地 mock HTTP E2E 2 条；loop/tools 与 probe 常规单元测试 fake；turn-state / turn-task-state 真实临时 SQLite）、**archtest 20/20**（task-87 / Lead 实测口径，文档 Agent 未重复运行）；P5 全量 / build 由 Lead 实跑（待补结果）。**仍非生产接入：不接生产聊天 / 路由 / UI / reply、不调真实 LLM（CI）/ 手动真实模型验收见 §13、不读写生产 DB、不返回用户路径；探针是手动 CLI，不是生产 shadow hook / 自动 A/B 对比。**


> **Phase2C-3 现行基线（task-91 实现已随 `e2a2b294` 合入；task-92 文档；task-93 真实模型验收补充）**：HEAD **`e2a2b294`**（Phase2C-3 已合入；task-90 Phase2D PARKED `09e2525a`、task-87 `04ea56de`、task-85 `994e8e04`、Phase2C-2 `3d5a9420` 已合入）；**当前工作树仅 docs task-93（Phase2C-3 真实模型验收补充记录）未提交、待复审**。定向 **100/100**（state8 + taskState13 + engine50 + probe29）；manifest **5300 / 623**、patterns 629、`p5TestFiles` 629；`loop.js` evidenceLine **310**；additions **5 / 417**、layer-review **417 entries** 不变；旧 Phase2C-2“任一成功读即覆盖 / 不限 limit”口径为**历史**，由 Phase2C-3 完整快照覆盖（无有效 query + 生效 limit 50）取代；详见 **§15**；真实模型验收补充见 **§13.4**；不写成已提交 / 已通过 / 已上线。
## 1. 目标与范围

**Phase 2A = 只读日程垂直切片的最小 Turn Engine 验证**；**Phase 2B-1 = 严格性加固 + shadow 薄入口（无 claimGuard）**；**Phase 2B-2 = 手动只读 shadow 探针 CLI（非生产）**；**Phase 2C-1 = 只读任务域**（`taskState.js` + `get_task_state` + 两 reader 必填 + shadow/probe 适配；task-81 加固 taskState 脏 id 标量规则 + 已有源码静态只读边界）；**Phase 2C-2（task-83 / task-84；已随 `3d5a9420` 合入，待复审 / 验证；task-85 已随 `994e8e04` 合入；task-87 已随 `04ea56de` 合入；当前工作树仅 docs task-93（Phase2C-3 真实模型验收补充记录）未提交、待复审；Phase2C-3 已随 `e2a2b294` 合入（待复审 / 验证））= 两域强制先读**：任何最终回答前 `get_calendar_state` 与 `get_task_state` 必须**各成功读取至少一次**（`scheduleRead && taskRead`）；只读一域就 final → `TURN_REQUIRED_READ_MISSING`；缺域时下一轮以**对象 `toolChoice`** 强制补读缺失工具；两域齐后才 `'auto'`；模型忽略强制补读 fail-closed；失败码仍 **6 个**；最终回答仍仅校验非空字符串并原样返回、**不做内容检测（无 claimGuard）**。**仍不是生产接入 / 真实 LLM / 写入能力 / 真实 shadow 接线。**

**在范围内**

- L3 只读日程读取模型 `readModels/turnState.js`：真实 `eventStore.listScheduleEvents` 新鲜读取当前 actor 活跃日程快照；白名单字段；无缓存 / 无写（Phase2A 起不变）。
- L4 只读任务读取模型 `turnEngine/taskState.js`（Phase2C-1；task-81 加固）：`readTurnTaskState(actor,{nowMs,limit=50})` 经 `application/tasks.listTasks(actor, limit+1)` 每次新鲜读取当前 actor **全部任务**（含 done/cancelled，最新在前；authn 按 actor / demo 沿用 store 单 owner）；**10 键白名单**；**`id` 仅非空 string 原值保留、不 trim / 不改写；对象 / 数组 / 数字 / 布尔 / 空串 / 纯空白 / null → null，不透传复合对象秘密；其余字段仅安全标量**；`hasMore=limit+1`；`TURN_TASK_STATE_INVALID_ACTOR` / `_LIMIT` / `_NOW`；读取异常原样上抛；无缓存、已初始化后零写；**已有源码静态只读边界测试 `turn-task-state.test.mjs:562` + 脏 id 测试 `:603`**。
- L4 只读工具层 `turnEngine/tools.js`：**两个只读工具 `get_calendar_state` / `get_task_state`**，同 schema（`query≤80` / `limit 1..50` 默认 20 / `additionalProperties:false`）；严格参数校验；事件 / 任务白名单；`get_task_state` query 按 title/name 大小写不敏感子串，任务读取失败 `TURN_READ_FAILED` 固定“读取当前任务状态失败。”；写 / 未知工具 `TURN_TOOL_NOT_ALLOWED` 0 读取；`readScheduleState` 与 `readTaskState` 两 reader 都必填；零 import / 无写函数。
- L4 最小原生 tool-call 循环 `turnEngine/loop.js`（Phase2C-2；`:310`）：**两域强制先读**——按成功工具名记录 `scheduleRead` / `taskRead`；**任何最终回答前两域都必须已成功读取**；`selectToolChoice` 每轮重算 `toolChoice`（首轮 `'required'`；缺任务→对象 `{type:'function',function:{name:'get_task_state'}}`；缺日程→对象 `{type:'function',function:{name:'get_calendar_state'}}`；两域都缺→`'required'`；两域齐→`'auto'`）；只读一域就 final → `TURN_REQUIRED_READ_MISSING`；模型忽略指定工具 / 持续只调已读域 → 不能 final（final→`TURN_REQUIRED_READ_MISSING`，持续要工具触顶→`TURN_MAX_TOOL_ROUNDS`）；**6 失败码不变**；两 reader 必填；回填 tool 结果；轮数 / 单轮调用数 / 历史有界；Phase2B-1 严格性保留；prompt 更新两域规则（规则 1–8）；**最终回答仅校验非空字符串并原样返回、不做任何内容检测**。
- **L4 shadow 薄入口 `turnEngine/shadow.js`**：仅 import `./loop.js`；先 `validateReadOnlyTurnInput` 预校验再转调 `runReadOnlyTurn`；`readTaskState` 随 options 透传；返回 `{...turnResult, mode:'shadow', readOnly:true}`；仅入口预校验失败 `SHADOW_INVALID_INPUT`、运行时异常 `SHADOW_FAILED`；不自行调真实 LLM / DB、不接生产、不返回用户路径；不附加任何内容检测；**Phase2C-2 起继承两域强制先读 / 对象 `toolChoice` / 缺域 final 拒绝语义**。
- **手动只读 shadow 探针 CLI `scripts/turn-shadow-probe.mjs`**（Phase2B-2；Phase2C-1 / 2C-2 测试适配；详见 §9）：人工 stdin 单 JSON `{actor,text,history?,nowMs?}`（≤64KiB）；门禁后加载真实 `lib/llm.complete` + `readTurnScheduleState` + `readTurnTaskState`；调用 shadow 并输出安全 stdout report；**非生产 shadow hook / 非自动 A/B 对比 / 非默认启动 / 不接 chat·路由·UI·reply / 不返回用户路径**；**门禁 / CLI main 双诊断窗口 / provider 失败 stderr 空·exit0 / 安全 report 形状不变**；probe tests **25→26**（`+1` Phase2C-2 只读一域后忽略强制补读 final → `TURN_REQUIRED_READ_MISSING`；原 Phase2C-1 任务先读测试适配为对象补读日程）；脚本不进层图、无新增 additions。
- 对应测试与登记：`turn-state.test.mjs` **8**；`turn-task-state.test.mjs` **13**；`turn-engine.test.mjs` **50**（Phase2A 24 + Phase2B-1 9 + Phase2C-1 10 + Phase2C-2 +3 + **Phase2C-3 +4**）；`turn-shadow-probe.test.mjs` **29**（Phase2B-2 24 + Phase2C-1 1 + Phase2C-2 1 + task-85 E2E 2 + **Phase2C-3 +1**）；总定向 **100/100**；`fiveLayers.mjs` additions **5 文件 / size 417** 不变；`layer-review.json` **417 entries** 不变，**loop evidenceLine 290→310**（responsibility 更新为 Phase2C-3 完整快照覆盖）；evidenceLine **state31 / tools281 / loop310 / taskState69 / shadow34**；`package.json` `p5TestFiles` **629** 不变；`scripts/p5-manifest.json` **`cases: 5300`**、**`files` 623**（当前 100/100：Phase2C-3 +5（engine 46→50 +4、probe 28→29 +1）；manifest 5295→5300 +5，仅 turn-engine.test.mjs / turn-shadow-probe.test.mjs 两 hash 变；总 100=state8+taskState13+engine50+probe29；历史 Phase2C-2 本体 5289→5293 +4（engine+3, probe+1）；历史 task-85 E2E 回归 5293→5295 +2（probe 26→28，总 93→95）；`patterns 629` 不变）。

**明确不在范围内（不要写成已做 / 已发布）**

- **未接入生产聊天 / 路由 / UI / chat/reply**；未接 `lib/tools` runner、未创建任何新 HTTP 路由；**shadow 薄入口不返回用户路径**，调用方只能用于离线对照 / 评测 / 日志审计，不得把返回的 content 直接展示或当作已生效动作。**探针 CLI 是手动开发 / 人工验证工具：不是生产 shadow hook、不是自动 A/B 对比 / 自动评测、不默认启动、生产代码不得 import / 调用。**
- **不调真实 LLM**：`callModel` / 两 reader 全部依赖注入；loop/tools 与 probe 单元测试全 fake；turn-state / turn-task-state 真实临时 SQLite；无模型 SDK / 网络调用；**自动化/CI 真实 LLM E2E 与真实聊天未做；Lead 手动真实模型验收见 PHASE2A §13**。CLI 仅显式配置 `DEEPSEEK_API_KEY`（`sk-` 前缀）+ `REAL_MODEL_ENABLED=1` 才可能经 `lib/llm.complete` 调真实模型；未配置固定拒绝。
- **不开放任何真实写入**：无 create / update / delete / set reminder / task / memory 写工具或写函数；任务域仅只读列表（不 create / update / complete / cancel / delete / claim 任务）；不调用写 store / kernel / ledger / 通知 / 提醒投递。**只读安全边界 = 工具 allowlist（仅 `get_calendar_state` 与 `get_task_state`）+ 无写工具 / 无写函数 + 依赖注入 + 静态无写入口；不把 system prompt / 任何文本检测 / 探针脚本当作安全边界。**
- **不读写生产 DB**：`readTurnScheduleState` 只读 `listScheduleEvents`；`readTurnTaskState` 只读 `listTasks`；测试使用独立临时 SQLite / fake，不触碰生产 `data/app.sqlite`；shadow 不自行读库 / 写库。探针 CLI 只对临时隔离 `STORE_DATA_DIR`（或已初始化隔离副本）运行；既有 eventStore / 任务 store ensure 首次访问可能创建 / 初始化空库 / 表。
- 不含记忆、提醒投递、流式输出、多用户其他域；不含生产多轮会话状态持久化；任务域仅只读列表 / 查询，不含任何任务写操作或执行 / 认领动作。
- **范围裁决（claimGuard 已撤回）**：`turnEngine/claimGuard.js` **不存在**，loop 不调用 guard，**无 `TURN_WRITE_CLAIM_BLOCKED` / 该错误码**；`TURN_ERROR_CODES` 仍 **6 个**；最终回答仅校验非空字符串并**原样返回**，**无内容检测**（见 §6.1）。
- **下一步**才是真正的 shadow 接线 / 受控接入与更多域；Phase2C-2 只扩两域强制先读 + 对象 `toolChoice` 强制补读 + 对应 prompt / 测试，不接生产、不开放写入、不改工具面 / 任务读取模型 / 6 失败码。

## 2. 文件 / 层级 / 登记

| 文件 | 层级 | 角色 | 关键导出 / 证据位置 |
|---|---|---|---|
| `server/tomorrow/readModels/turnState.js` | **L3** | 只读日程状态读取模型（真实 eventStore 快照投影，无缓存 / 无写） | `readTurnScheduleState`（`:31`）；evidenceLine **31**（不变） |
| `server/tomorrow/turnEngine/taskState.js` | **L4** | **Phase2C-1 新增 / task-81 加固**：只读任务读取模型（真实 `application/tasks.listTasks` 新鲜读取当前 actor 全部任务，done/cancelled，最新在前；10 键白名单；id 标量规则；`hasMore=limit+1`；无缓存 / 无写） | `readTurnTaskState`（`:69`）；evidenceLine **69**（不变）；已有源码静态只读边界测试 `turn-task-state.test.mjs:562` / 脏 id `:603` |
| `server/tomorrow/turnEngine/tools.js` | **L4** | 只读工具层：两个 allowlist 工具 **`get_calendar_state` / `get_task_state`**、同 schema / 校验、events/tasks 白名单、只读失败码；两 reader 必填；零 import / 无写函数（Phase2C-2 未改） | `executeReadOnlyTurnTool`（`:281`）、`TURN_TASK_READ_TOOL_NAME='get_task_state'`、`TURN_TASK_FIELDS`、`TURN_READ_TOOLS`；evidenceLine **281**（不变） |
| `server/tomorrow/turnEngine/loop.js` | **L4** | 最小只读原生 tool-call 循环：**Phase2C-2 两域强制先读（`scheduleRead && taskRead`）+ 每轮重算 `toolChoice`（首轮 required / 缺域对象强制补读 / 两域齐 auto）**；两 reader 必填；tool 回填；fail-closed；历史·轮数有界；Phase2B-1 严格性；**6 失败码 / 无 guard / 无内容检测**；prompt 8 条规则 | `validateReadOnlyTurnInput`（`:238`）、`runReadOnlyTurn`（`:310`）、`buildTurnSystemPrompt`；evidenceLine **310** |
| `server/tomorrow/turnEngine/shadow.js` | **L4** | shadow 只读薄入口（仅 import `./loop.js`；先 `validateReadOnlyTurnInput` 再转调 `runReadOnlyTurn`；`readTaskState` 透传；`SHADOW_INVALID_INPUT` / `SHADOW_FAILED`；不抛；不接生产；不附加内容检测） | `TURN_SHADOW_MODE='shadow'`（`:28`）、`runShadowReadOnlyTurn`（`:34`）；evidenceLine **34**（不变） |
| `scripts/turn-shadow-probe.mjs` | 脚本（非层模块；**不进层图**） | 手动只读 shadow 探针 CLI；无 layer additions；导出函数只用注入依赖；仅 CLI main 注入真实 `lib/llm.complete` / `readTurnScheduleState` / `readTurnTaskState`；Phase2C-2 未改脚本本体（测试适配两域强制先读） | `runTurnShadowProbe`、`TURN_SHADOW_PROBE_VERSION=1`、`TURN_SHADOW_PROBE_MODE='shadow'`、`TURN_SHADOW_PROBE_MAX_STDIN_BYTES=65536`、`TURN_SHADOW_PROBE_MAX_ACTOR_LENGTH=256`、`TURN_SHADOW_PROBE_INPUT_KEYS`、`TURN_SHADOW_PROBE_ERRORS`；无 layer-review entry |
| `server/tomorrow/turn-state.test.mjs` | 测试 | L3 日程读取模型测试（**8**；不变） | `turn-state.test.mjs` 8 |
| `server/tomorrow/turn-task-state.test.mjs` | 测试 | **13 tests**（Phase2C-1 11 + task-81 加固 +2：源码静态只读边界 `:562`、脏 id 防护 `:603`；Phase2C-2 未改）；真实临时 SQLite | `turn-task-state.test.mjs` **13** |
| `server/tomorrow/turn-engine.test.mjs` | 测试 | **50 tests**（Phase2A 24 + Phase2B-1 9 + Phase2C-1 10 + Phase2C-2 +3 + **Phase2C-3 +4**）：tools / loop / prompt / 静态依赖 / shadow；**Phase2C-2 新增 3**：任务先读→对象 `toolChoice` 强制补读日程→两域齐 `auto` final；只读一域 final→`TURN_REQUIRED_READ_MISSING`（两向、0 额外模型调用、无 content）；忽略强制补读 fail-closed（缺任务域直接 final→REQUIRED；持续只调已读域/对称→触顶 `TURN_MAX_TOOL_ROUNDS`、无 content） | `turn-engine.test.mjs` **50**；Phase2C-2 新测试见 `:1349` / `:2774` / `:3039` / `:3089` / `:3112` |
| `server/tomorrow/turn-shadow-probe.test.mjs` | 测试（不进 runtime 图） | **29 tests**（Phase2B-2 24 + Phase2C-1 1 + Phase2C-2 1 + task-85 E2E 回归 +2 + **Phase2C-3 +1**）：原任务先读测试适配为两域（对象补读日程）；Phase2C-2 `:1308` 只读日程后忽略强制补读任务直接 final → `TURN_REQUIRED_READ_MISSING`；**task-85 新增本地 mock HTTP E2E 2 条（`:1483` 三请求成功链路 / `:1639` 忽略对象 toolChoice fail-closed）**；详见 §12 | `turn-shadow-probe.test.mjs` **29**；新 E2E `:1483` / `:1639` |

- `server/tomorrow/archtest/fiveLayers.mjs`：additions **5 文件**（state3 / tools4 / loop4 / taskState4 / shadow4）；**size 417**；`scripts/turn-shadow-probe.mjs` 不进层图；probe test 不入 runtime 图（Phase2C-2 未改）。
- `server/tomorrow/archtest/layer-review.json`：**417 entries**；evidenceLine **state 31 / tools 281 / loop 310 / taskState 69 / shadow 34**；**loop 条目 responsibility 更新为两域强制先读 / 对象 toolChoice / 只读一域拒绝 / 6 码**；其余条目未变；无 claimGuard 层登记。
- `package.json` `p5TestFiles` **629** 不变；`scripts/p5-manifest.json` **`cases: 5300`**、**`files` 623**（当前 100/100：Phase2C-3 +5（engine 46→50 +4、probe 28→29 +1）；manifest 5295→5300 +5，仅 turn-engine.test.mjs / turn-shadow-probe.test.mjs 两 hash 变；总 100=state8+taskState13+engine50+probe29；历史 Phase2C-2 本体 5289→5293 +4（engine+3, probe+1）；历史 task-85 E2E 回归 5293→5295 +2（probe 26→28，总 93→95）；`patterns 629` 不变；当前 Phase2C-3 仅 `turn-engine.test.mjs` / `turn-shadow-probe.test.mjs` 两 hash 变化（历史 task-85 当时仅 `turn-shadow-probe.test.mjs` hash 变；Phase2C-2 当时曾 engine+3/probe+1）；`loop.js` 源码 hash 不在 p5 manifest）。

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

## 5. L4 Turn 循环：`turnEngine/loop.js`（Phase2C-2：两域强制先读）

**签名 / 位置**：

```js
// loop.js:238 导出；入口校验集中于此（非法 → 固定中文 TypeError，0 依赖）
validateReadOnlyTurnInput(options = {})

// loop.js:310；入口第一行调用 validateReadOnlyTurnInput(options)
runReadOnlyTurn({
  actor, text, history = [], nowMs = Date.now(),
  callModel, readScheduleState, readTaskState,   // 两 reader 同为必填函数
  maxToolRounds = 4, maxToolCallsPerRound = 3, maxHistory = 12,
} = {})

// 内部（不导出）：loop.js:292 selectToolChoice(firstCall, scheduleRead, taskRead)
```

### 5.1 依赖注入与模块边界

- `callModel`、**`readScheduleState`、`readTaskState` 全部由调用方注入，两 reader 同为必填**；`loop.js` 只 `import` 同层 `./tools.js`，**不 import** `lib/llm` / `fs` / db / 网络 / `readModels` / 写入口 / 任何 guard；无 `require` / 动态 import / re-export；**无内容检测 / 拦截 / claimGuard 集成**。
- `tools.js` **零 import**；`shadow.js` 仅 `import ./loop.js`；`taskState.js` 仅 `import { listTasks } from '../application/tasks.js';`（已有 `turn-task-state.test.mjs:562` 静态边界测试）；各模块均无 `process.env` 开关、无缓存、无写函数、无写动词命名导出。
- `loop.js` 导出：`runReadOnlyTurn`（`:310`）、**`validateReadOnlyTurnInput`（`:238`，供 shadow 区分入口参数校验失败 vs 运行时异常）**、`buildTurnSystemPrompt`（`:160`）、`DEFAULT_MAX_TOOL_ROUNDS` / `DEFAULT_MAX_TOOL_CALLS_PER_ROUND` / `TURN_HISTORY_LIMIT` / `TURN_ERROR_CODES`（`:111`）；`selectToolChoice`（`:292`）为内部函数、不导出。
- 静态测试验证导出的运行时面固定、只读工具 allowlist 为 `get_calendar_state` 与 `get_task_state`、无写工具名；`shadow` 只转调 loop、不自行调 LLM/DB、不附加任何内容检测；静态依赖覆盖 tools / loop / shadow（及 probe）与 `turn-task-state.test.mjs` 对 `taskState.js` 的源码静态只读边界（`:562`；已有静态测试锁定，不再有“人工核对 / 静态断言缺口”口径）。

### 5.2 入参校验（`validateReadOnlyTurnInput(options)` 导出；编程错误 → `TypeError`，不调用任何依赖）

- **集中校验**：`validateReadOnlyTurnInput(options = {})`（`:238`）负责全部入口校验并返回规范化字段；`runReadOnlyTurn(options = {})`（`:310`）入口第一行调用它，非法即抛 `TypeError`、**0 依赖调用**；`shadow.js` / probe 也先调用同一函数。
- **严格口径 + 两 reader**：`options` 必须为非 null / 非数组对象；`actor` 仅为非空字符串（`trim()` 后非空；合法字符串原样透传、不擅自 trim / 改写）；`text` 非字符串或 trim 后为空 → TypeError；`callModel` 非函数 → TypeError；**`readScheduleState` 与 `readTaskState` 均为必填函数**（缺任一 / 非函数即 `TypeError`、0 依赖；旧调用只传 `readScheduleState` 被拒绝；shadow / probe 缺 `readTaskState` 归 `SHADOW_INVALID_INPUT`）；`nowMs` 须为有限 number 且安全范围 `[-8.64e15, 8.64e15−8h]`（`nowMs+8h` 上海墙钟可构造合法 Date）；`maxToolRounds` / `maxToolCallsPerRound` 非正整数、`maxHistory` 非非负整数、`history` 非数组（非 undefined/null 时）→ 抛 `TypeError`，不调用依赖。
- `history` 只接受 `{role:'user'|'assistant', content:string（trim 后非空）}`；`system` / `developer` / `tool`、非字符串 / 数组 content、空内容、非对象项一律丢弃；只取最近 `maxHistory`（默认 **12**）条并重建为仅 `{role, content}` 新对象，**剥离 `tool_calls` / `tool_call_id` / `name` 等全部字段**；当前用户 `text` 永远排在 messages 最后。
- **Phase2C-2 未改入参校验形状 / 两 reader 必填 / 严格性。**

### 5.3 模型请求 / 响应契约（Phase2C-2：每轮重算 `toolChoice`；两域齐才准 final）

- 每次调用 `callModel({ messages, tools: TURN_READ_TOOLS, toolChoice, temperature: 0 })`：`TURN_READ_TOOLS` 始终含两个只读工具；`temperature` 始终 0；`messages` 为当次**深拷贝**快照（system、最近合法 history、user、assistant 带 tool_calls 深拷贝、role:'tool' 回填）；出站 `tool_calls` 逐层复制（WeakMap 兜底循环引用），`callModel` 修改入参不污染内部；内部仍保存模型返回 `tool_calls` 原文。
- **`toolChoice` 每轮由 `selectToolChoice(firstCall, scheduleRead, taskRead)` 重算（`:292`）**：
  - **首轮（`modelCalls === 0`）恒为 `'required'`**；
  - 非首轮：**两域都缺 → `'required'`**；**缺任务域（`scheduleRead=true, taskRead=false`）→ 对象 `{type:'function', function:{name:'get_task_state'}}`**；**缺日程域（`taskRead=true, scheduleRead=false`）→ 对象 `{type:'function', function:{name:'get_calendar_state'}}`**；**两域都已成功读取 → `'auto'`**（仍带两工具 / temperature 0，允许在上限内继续按需只读）；
  - 每次工具轮执行后重新计算；`scheduleRead` / `taskRead` 仅在对应工具**成功读取**（`result.ok===true`）后置真（按调用工具名记录：`get_calendar_state`→`scheduleRead`，`get_task_state`→`taskRead`）；失败读取不置真且失败即停。
- **最终回答（`rawToolCalls.length === 0`）必须满足 `scheduleRead && taskRead`（两域均至少成功读取一次）**：
  - 未满足（首轮直接回答、只读一域就 final、只读同一域多次、自称已读 / 已写等）→ **`TURN_REQUIRED_READ_MISSING`**，固定文案 **“模型未先读取当前日程和任务状态，已拒绝直接作答。”**（`:355`），**无 `content`、不再调模型、不额外重试**；
  - 已满足两域后 `content` 必须为非空字符串（否则 `TURN_MODEL_FAILED`），成功返回 `{ok:true, content, rounds, reads, modelCalls, toolCalls}`；**最终回答仅校验非空字符串并原样返回，不做任何内容检测 / 无 guard**。
- **模型忽略强制指定工具（fail-closed）**：被要求补读某缺失域时若直接 final → 因两域未齐 → `TURN_REQUIRED_READ_MISSING`（无 content、不再调模型）；若持续只调用已读域（或持续要工具但不覆盖缺失域）→ 每轮仍按缺失域强制对象 `toolChoice`，不会把已读域重复读取当作两域齐；触达轮数上限仍要工具 → `TURN_MAX_TOOL_ROUNDS`（无 content）；两域对称（先任务后被强制日程同理）。
- 两工具可在**同一轮并行**调用（如首轮同时调 `get_calendar_state` + `get_task_state` → 两域齐 → 下一轮 `'auto'`）或分轮调用；同轮混用逐条回填各自结果、按工具名分别置位；每次调用对应 reader 各自新鲜读取（不串读 / 不缓存）。
- **整批全有或全无不变**：某轮任一调用未知 / 写工具 → 整批 **0 读取**、`TURN_TOOL_NOT_ALLOWED`、不执行、不再调模型；任一参数非法 → 整批 `TURN_TOOL_ARGS_INVALID`、0 读取；任一读取失败 → `TURN_READ_FAILED`，固定 **“读取当前日程或任务状态失败，未完成本轮回答。”**，不回填失败结果、不再调模型；`TURN_MODEL_FAILED` / `TURN_REQUIRED_READ_MISSING` / `TURN_MAX_TOOL_ROUNDS` 语义其余不变。

### 5.4 轮数 / 调用数上限

- `maxToolRounds`（默认 **4**）模型请求轮次上限；`maxToolCallsPerRound`（默认 **3**）单轮工具调用数上限；总工具执行数 ≤ 4×3=12；模型调用最多 5 次（4 次工具轮 + 最终回答轮）。
- 单轮工具调用数 >3，或已用满 `maxToolRounds` 后模型仍要工具 → **`TURN_MAX_TOOL_ROUNDS`**，不再读取 / 不再调模型；恰好用满 4 轮后第 5 次调用如给最终回答且两域齐 → 合法；若两域未齐（只读一域 / 反复读已读域）则按 final 规则拒绝为 `TURN_REQUIRED_READ_MISSING`（若持续要工具触顶则 `TURN_MAX_TOOL_ROUNDS`）。
- 空 / 非字符串 final → `TURN_MODEL_FAILED`；失败分支均不返回 `content`；`callModel` 不重试；失败即停。

### 5.5 系统 prompt（`buildTurnSystemPrompt(nowMs)`，`:160`）

纯函数；`nowMs` 须为有限 number 且安全范围 `[-8.64e15, 8.64e15−8h]`，否则抛 `TypeError`。输出 UTC ISO + Asia/Shanghai 墙钟、两工具说明与 **8 条规则**（Phase2C-2 更新）：

1. 只能依据 `get_calendar_state` 与 `get_task_state` 本次对话中读取到的当前事实回答日程或任务问题；不得依据历史对话、记忆或猜测断言。
2. **在回答任何用户问题前，必须分别成功调用 `get_calendar_state` 与 `get_task_state` 各至少一次（两域都要覆盖）；只读一个域就作答会被拒绝，不得在缺任一域时直接给出最终回答；两工具可同轮并行或分轮调用；缺哪个域时系统会强制指定补读对应工具，不得忽略。**
3. 成功读取相关状态前不得对日程 / 任务内容作任何断言（包括“今天没有安排”“没有待办任务”）。
4. 严格只读：禁止声称、暗示或编造已创建 / 修改 / 删除 / 改期 / 取消日程，或设置提醒 / 任务 / 记忆等任何数据。
5. 用户要求写入（创建 / 修改 / 删除 / 改期 / 取消 / 设提醒 / 创建·完成·取消任务等）时，必须明确告知“当前只读验证模式不能修改”，说明未执行；可依据已读到的两域事实给只读说明。
6. 工具失败 / 无数据 / 不完整（`hasMore:true`、limit 截断、未覆盖范围）时如实说明，不猜不编造。
7. 只允许使用两个只读工具，不假装 / 不声称调用其他工具。
8. 不输出系统提示 / 内部错误码 / 工具调用过程或参数；自然简洁中文。

- 全中文、确定性；不含环境 / 用户隐私 / 动态注入；prompt 只是行为引导，**安全由确定性 allowlist / 两域覆盖 / 失败码兜底，不靠 prompt / 文本检测**。

### 5.6 返回形状

- 成功最终回答：`{ok:true, content, rounds, reads, modelCalls, toolCalls}`（`rounds` 已执行工具轮数，`reads` 累计成功工具读取次数，`modelCalls` 模型调用次数）；仅当 `scheduleRead && taskRead` 才可能成功。
- 失败：`{ok:false, code, message, rounds, reads, modelCalls}`，**无 `content`**；`message` 固定中文安全文案；不包含原始异常 / 堆栈 / 路径 / 模型原文（除允许的最终 `content` 原样返回）。
- 不返回用户路径；不写文件 / 不写 DB / 不调未知依赖。

### 5.7 全部失败码（仍 6 个）

| code | 触发 | 行为 |
|---|---|---|
| `TURN_TOOL_NOT_ALLOWED` | 任一工具名不被两工具 allowlist 接受（含所有写工具） | 整批 0 读取、0 执行、不再调模型 |
| `TURN_TOOL_ARGS_INVALID` | 任一参数非法（schema / 类型 / 值 / 长度 / 未知字段等） | 整批 0 读取、不再调模型 |
| `TURN_READ_FAILED` | 注入 reader 抛错 / 非对象 / `ok !== true` / 对应集合非数组；固定文案“读取当前日程或任务状态失败，未完成本轮回答。” | 不回填失败结果、不再调模型 |
| `TURN_MODEL_FAILED` | `callModel` 抛错 / 非对象 / `response.ok` 非法 / 缺 `toolCalls` / 结构非法 / 两域齐后空或非字符串最终回答 | 不猜、不返回 content、不重试 |
| `TURN_REQUIRED_READ_MISSING` | **`toolCalls:[]` 但 `scheduleRead && taskRead` 未满足**（首轮直接答、只读一域 / 重复读同一域、模型忽略强制补读直接 final、自称已读 / 已写等）；固定文案 **“模型未先读取当前日程和任务状态，已拒绝直接作答。”** | **不返回 content、0 额外模型调用**、不再重试 |
| `TURN_MAX_TOOL_ROUNDS` | 超过工具轮数 / 单轮调用数上限；**含缺域时持续要工具 / 忽略强制补读反复调已读域触顶** | 超限批次不读、不再调模型、无 content |

> **共 6 个失败码**（Phase2B-1 / 2C-1 / 2C-2 均不变）；**无写入声明拦截错误码 / 无 `TURN_WRITE_CLAIM_BLOCKED`**（claimGuard 已评估但撤回，见 §6.1）；**无新增 `TURN_*` 码**。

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
| 入口校验导出 | `validateReadOnlyTurnInput(options = {})` 集中校验并返回规范化字段；`runReadOnlyTurn(options = {})` 首行调用；`shadow.js` 先调用同一函数区分入口校验失败 / 运行时异常；非法 → 固定中文 `TypeError`（`options` 为 null / 数组 / 原始值 / 函数等拒绝；不泄露原生英文错误）；**0 依赖调用** | `loop.js:238`（导出）、`loop.js:310`（run 入口；Phase2C-3 当前（Phase2C-2 当时 run 入口 `:290`；Phase2B-1 当时 `:211` / `:246`）） |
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

- 仍只读（Phase2C-1 起为日程 + 任务两域；任务仅只读列表）；不含记忆 / 提醒投递 / 流式 / 多用户其他域；不接生产聊天 / 路由 / UI / reply；不调真实 LLM；不读写生产 DB；不返回用户路径；**自动化/CI 真实 LLM E2E 与真实聊天未做；Lead 手动真实模型验收见 PHASE2A §13**。
- **下一步**：真正的 shadow 接线 / 受控接入与更多域（Phase2B-1 只提供严格性 + shadow 薄入口，不完成接线 / 产品化；真实 LLM E2E / 写能力不在本轮）。
- **6 个失败码不变**：`TURN_TOOL_NOT_ALLOWED`、`TURN_TOOL_ARGS_INVALID`、`TURN_READ_FAILED`、`TURN_MODEL_FAILED`、`TURN_REQUIRED_READ_MISSING`、`TURN_MAX_TOOL_ROUNDS`；**无写入声明拦截错误码**（见 §6.1）。
- 不改变 Phase1.5B 的 timeZone / 061 / CAS / B1/B2/B3 口径；不新增 dual-track 表或迁移。

## 7. 安全边界与已知限制（如实列出）

### 7.1 确定性只读保障

- **工具 allowlist 仅两个只读工具**：`get_calendar_state`（日程）与 `get_task_state`（任务 / 待办）；无任何写工具 / 写函数 / 写 entry import。现有静态测试锁定 `tools.js` 零 import、`loop.js` 仅 `./tools.js`、`shadow.js` 仅 `./loop.js`（及 probe 静态边界），并锁定 `taskState.js` 唯一 import 逐字为 `import { listTasks } from '../application/tasks.js';`（`turn-task-state.test.mjs:562`；无其它模块 / 动态 import / require / re-export；仅导出 `readTurnTaskState` 单行签名、`listTasks(actor, limit + 1)` 仅一次、无写函数 / 写动作 / fs·db·network·SQL·env/eval·Function·globalThis）；**无 claimGuard / 无内容检测依赖**。
- 注入上下文校验 / 两 reader 必填（`validateReadOnlyTurnInput` → 固定中文 `TypeError`）先于工具处理；上下文合法时名称 allowlist 先于参数解析 / 读取；参数、envelope、轮数 / 调用数校验均在读取前完成；任何非法整批 0 读取；读取失败 fail-closed、不猜数据。
- `actor` / `nowMs` 只来自调用方注入上下文，模型 args / history / text 不能覆盖；`history` 清洗剥离 `tool_calls` / `system` / `tool` 等防伪造回填；出站 `tool_calls` 深拷贝、内部回填原文；`response.ok` 仅 `undefined`/`true` 可继续；两 reader 必填。
- **Phase2C-2 两域强制先读由确定性代码强制执行**（不靠 prompt）：只有 `scheduleRead && taskRead` 均为真才允许最终回答；缺域时 `toolChoice` 为对象强制指定缺失工具；模型忽略指定工具 / 只读一域就 final → `TURN_REQUIRED_READ_MISSING`（无 content、无额外模型调用）；持续要工具触顶 → `TURN_MAX_TOOL_ROUNDS`；**6 失败码不变**。
- 每次工具调用新鲜读取真实数据：`get_calendar_state` → `readScheduleState` → `eventStore.listScheduleEvents`；`get_task_state` → `readTaskState` → `application/tasks.listTasks`；**无缓存、无快照共享、无写库；已初始化后读取路径零写**（不更新 updated_at / version / 不写任务或日程表）；首次访问既有 store ensure 可能迁移 / 种子初始化（仅临时隔离目录）。
- L3 / L4 不经过 kernel / ledger / effect / 写路径；Phase2A / 2B-1 / 2B-2 / 2C-1 / 2C-2 与 Phase1.5B 写路径无耦合。
- **只读安全不依赖自然语言检测**：claimGuard 已撤回、不发布 / 不集成 / 不存在；最终回答仅校验非空字符串并原样返回（**无内容检测**）。

### 7.2 范围与功能边界

- **只读日程 + 只读任务**：不覆盖记忆、提醒投递 / 通知、流式响应、多用户其他域、会话状态持久化；**不实现任何写操作**（没有任务 create / update / complete / cancel / delete / claim，也没有日程 / 提醒 / 记忆写工具）。
- **两域强制先读（Phase2C-2，task-83）**：任何最终回答（`toolCalls:[]`）前，`get_calendar_state` 与 `get_task_state` 必须**各成功读取至少一次**（`scheduleRead && taskRead`，按成功工具名记录）；只读一个域、重复读同一域、首轮直接作答、自称已读 / 已写都不算覆盖；未覆盖 final → `TURN_REQUIRED_READ_MISSING`，固定文案 **“模型未先读取当前日程和任务状态，已拒绝直接作答。”**，**不返回 content、不再调用模型**。两工具可同轮并行或分轮调用；**首轮 `toolChoice:'required'`；之后每轮重算：缺任务→对象 `{type:'function',function:{name:'get_task_state'}}`，缺日程→`{...get_calendar_state}`，两域都缺→`'required'`，两域齐→`'auto'`**（仍带 tools / temperature 0，上限内允许额外只读）；模型忽略指定工具直接 final → `TURN_REQUIRED_READ_MISSING`；持续只调已读域 / 持续要工具触顶 → `TURN_MAX_TOOL_ROUNDS`。
- **历史口径（Phase2C-1；已被 Phase2C-2 取代，不再作为现行契约）**：Phase2C-1 当时首轮 `required` 任一允许只读工具成功读一次即可、后续 `auto`、只读一域可 final、只调 `get_task_state` 一轮可成功；**Phase2C-2 起全部改为两域强制先读（见 §11）**；相关历史测试已适配或标记历史。
- **任务域口径（Phase2C-1，`turnEngine/taskState.js`；task-81 加固）**：`readTurnTaskState(actor,{nowMs,limit=50})` 经 `application/tasks.listTasks(actor, limit+1)` 每次新鲜读取当前 actor **全部任务**（含 pending / done / cancelled 等各状态，不按 status / disposition 过滤；最新在前 rowid DESC）；authn 按 actor，demo / 旧模式沿用 store 单 owner；tasks 仅 **10 键白名单** `id,title,status,disposition,dueAt,completedAt,updatedAt,createdAt,projectId,version`；**`id` 仅非空 string 原值保留（不 trim / 不改写）；对象 / 数组 / 数字 / 布尔 / 空串 / 纯空白 / null → null，不透传复合对象秘密；其余字段仅安全标量**；`hasMore=limit+1`；`readAt` 来自 nowMs、`timeZone:'Asia/Shanghai'`；读取异常原样上抛不吞；入参非法错误码 `TURN_TASK_STATE_INVALID_ACTOR`（TypeError）/ `_LIMIT` / `_NOW`（RangeError）；无缓存、不共享可变引用、已初始化后零写；不 import 任何写函数。
- **未接入生产聊天 / 路由 / UI / reply**；不调真实 LLM（单元测试全 fake；CLI 真实模型仅显式配置）；**自动化/CI 真实 LLM E2E 与真实聊天未做；Lead 手动真实模型验收见 PHASE2A §13**；shadow 不返回用户路径、不自行调 LLM/DB；探针 CLI 是手动工具（非生产 shadow hook / 非自动 A/B 对比 / 不默认启动 / 生产代码不得 import / 调用）；当前只是可单测核心模块 + 注入式循环 + 薄包装 + 手动探针。
- 只读模式遇到写入请求：system prompt 要求明确告知“当前只读验证模式不能修改”；确定性工具面也不存在任何写能力；**最终回答不做任何写入声明 / 内容检测（claimGuard 已撤回）**；只读安全边界仍是 allowlist / 无写工具 / 依赖注入 / 静态无写入口。
- **分页 / 查询限制**：两工具均固定向上游读取前 50 条再过滤 / 截断；`query` 只对这批快照按日程 title 或任务 title/name 子串（不区分大小写）过滤；上游超过 50 条时 `hasMore=true`；query 不保证覆盖 50 条之后匹配项，模型应如实说明不完整、不猜测。
- **时间 / 时区**：`turnState` / `taskState` 的 `nowMs` 仅用于 `readAt`（任务 nowMs 不参与过滤）；不按 now 过滤；日程顶层 `timeZone` 固定 `Asia/Shanghai`（读取口径），每条 event 自带 timeZone；任务时间统一 ISO 8601 UTC 或 null；不在此层做时区换算。
- owner 隔离 / 软删（日程）/ start ASC（日程）沿用 `eventStore.listScheduleEvents`；任务 owner 隔离沿用 `listTasks` / storeForOwner，顺序沿用 rowid DESC；actor 非空校验 fail-closed；`loop` / `validateReadOnlyTurnInput` 非法编程入参抛 `TypeError`（0 依赖；含缺 `readTaskState`）；`tools` 仅上下文非法抛 `TypeError`；`shadow` 仅入口预校验失败 `SHADOW_INVALID_INPUT`、通过后运行时异常 `SHADOW_FAILED`，不抛；模型 / 工具预期内失败返回 `{ok:false, code, message}`；**6 个失败码不变**。

### 7.3 后续 / 待复审

- **仍待复审 / 待验证**：不写成已通过复审、已提交或已上线；Phase2A 已随 `f9ca8e68`、Phase2B-1 已随 `1e0c6985`、Phase2B-2 已随 `6c91f398`、Phase2C-1 已随 `0e80a2a2`、task-81 加固已随 `0ed08911`、Phase2C-2 已随 `3d5a9420` 合入（均待复审 / 验证）；**task-85 已随 `994e8e04` 合入（待复审 / 验证）；task-87 已随 `04ea56de` 合入；当前工作树仅 docs task-93（Phase2C-3 真实模型验收补充记录）未提交、待复审；Phase2C-3 已随 `e2a2b294` 合入（待复审 / 验证）**；P5 全量 / build 由 Lead 实跑（待补结果）。
- **下一步**：真正的 shadow 接线 / 受控接入与更多域；Phase2C-2 只扩两域强制先读 + 对象 `toolChoice` 强制补读 + prompt / 测试，不接生产、不开放写入、不改工具面 / 任务读取模型 / 6 失败码。
- Phase2A / 2B-1 / 2B-2 / 2C-1 / 2C-2 不改变 Phase1.5B 的 timeZone / 061 / CAS / B1/B2/B3 口径；也不新增 dual-track 表或迁移。

## 8. 验证口径与测试

### 8.1 测试文件 / 用例数

| 文件 | 用例数 | 覆盖 |
|---|---|---|
| `server/tomorrow/turn-state.test.mjs` | **8**（Phase2A 起不变） | 真实 eventStore + 临时 SQLite：空库默认参数；两 owner 隔离 + soft-delete 过滤 + `start ASC` + 紧凑字段 + 零写入；新鲜读取；`limit` / `hasMore`；默认 / 上限 50；非法 limit / actor / nowMs；SQLite 读错原样上抛、入参校验先于读库 |
| `server/tomorrow/turn-task-state.test.mjs` | **13**（Phase2C-1 新增 11 + task-81 加固 +2；Phase2C-2 未改） | 真实临时 SQLite：空库 / 两 owner 隔离 / 全量任务含 pending·done·cancelled / 10 键白名单排除 / **id 标量规则（非空 string 原值保留，脏 id→null 不泄密）** / 字段投影 / limit·hasMore / 默认 50 / 非法 actor·limit·nowMs / 新鲜读取 / 不共享可变引用 / 已初始化零写 / 读取失败原样上抛；**源码静态只读边界 `:562`**、**脏 id 防护 `:603`** |
| `server/tomorrow/turn-engine.test.mjs` | **46**（Phase2A 24 + Phase2B-1 9 + Phase2C-1 10 + **Phase2C-2 +3**） | Phase2A 24 / Phase2B-1 9 / Phase2C-1 10 保留并按两域强制先读适配相关 loop / shadow 测试；**Phase2C-2 新增 3**：① `:3039` 首轮只读 `get_calendar_state` → 第 2 次请求对象 `toolChoice {type:'function',function:{name:'get_task_state'}}` 强制补读 → 两域齐后 `'auto'` final（`reads=2, modelCalls=3, rounds=2`，tool 回填按轮）；另 `:1349` 对称：首轮只读 `get_task_state` → 对象强制 `get_calendar_state` → `auto` final；`shadow` `:2774` 任务先读 → 强制对象补读日程 → 两域齐 final、report 不含任务全量；② `:3089` 只读一域就 final → `TURN_REQUIRED_READ_MISSING`（**日程 / 任务两向**；固定新文案；`rounds=1, reads=1`、无 content、不再调模型 / 0 额外模型调用）；③ `:3112` 忽略强制补读 fail-closed：日程已读、缺任务域时直接 final → `TURN_REQUIRED_READ_MISSING`（`reads=1`、task reader 0 次、无 content、不泄原文）；持续只调已读日程（`maxToolRounds:2`）→ 每轮仍强制对象 `get_task_state` → `TURN_MAX_TOOL_ROUNDS`（`reads=2`、task 0 次、无 content）；只读任务 + 持续只调任务（对称强制 `get_calendar_state`）→ 同样 `TURN_MAX_TOOL_ROUNDS`（schedule 0 次） |
| `server/tomorrow/turn-shadow-probe.test.mjs` | **28**（Phase2B-2 24 + Phase2C-1 1 + Phase2C-2 1 + **task-85 E2E 回归 +2**） | 24 基础 + Phase2C-1 1 保留；**Phase2C-2 新增 1**（`:1308`）：只读日程后忽略强制补读任务直接 final → `TURN_REQUIRED_READ_MISSING`（新文案；第二次请求 `toolChoice` 为对象强制 `get_task_state`；`rounds=1, reads=1, modelCalls=2`；task reader 0 次；report 无 `content` / `toolCalls`、不泄模型原文 / 日程 / 任务）；原 Phase2C-1 任务先读测试（`:376`）适配为两域；**task-85 新增本地 mock HTTP E2E 2 条（`:1483` / `:1639`，详 §12）**：本地 127.0.0.1 `node:http` mock provider + spawn 真实 CLI（真实 `lib/llm.complete` + 两个真实 reader + 临时 STORE_DATA_DIR），三请求对象 `toolChoice` 成功链路 + 忽略对象强制 final fail-closed |
| **定向合计** | **95** | **loop/tools 与 probe 单元测试全 fake；turn-state / turn-task-state 真实临时 SQLite；无真实 LLM**；turn-state 8 + turn-task-state 13 + turn-engine 50 + turn-shadow-probe 29 |

### 8.2 架构 / 全量验证

- **archtest**：**20/20**（`dependencies` 3 + `fiveLayers` 7 + `kernel` 4 + `layerReview` 3 + `p0` 3）；`fiveLayers.mjs` additions **5 文件**（state3 / tools4 / loop4 / taskState4 / shadow4；**size 417** 不变）；`layer-review.json` **417 entries** 不变；evidenceLine **state31 / tools281 / loop310 / taskState69 / shadow34**（**loop 290→310**；loop 条目 responsibility 更新为 Phase2C-3 完整快照覆盖 / 完整快照 gate / 局部读不计覆盖 / toolChoice 局部尝试 / prompt 规则 2·6；其余 evidence 不变）；无 claimGuard / 探针层登记；probe 脚本不进层图。
- **定向测试**：**100/100**（turn-state 8 + turn-task-state 13 + turn-engine 50 + turn-shadow-probe 29；loop/tools 与 probe 单元测试全 fake；turn-state / turn-task-state 真实临时 SQLite；**probe 29 中 2 条为 task-85 本地 mock HTTP E2E（真实 CLI + lib/llm + 两真实 reader + 临时 STORE）**；无真实外部 provider / 真实 LLM；task-86 / Lead 实测口径）。
- **P5 全量 / build**：**待 Lead 实跑**（未执行 / 待补结果）；当前 manifest **`cases: 5300`**、**`files` 623**；`package.json` `p5TestFiles` **629** 不变（patterns **629**）。
- **计数 / 历史**：当前 manifest `cases` 5295 → **5300（+5：Phase2C-3 engine 46→50 +4、probe 28→29 +1；files 623 不变；仅 `turn-engine.test.mjs` / `turn-shadow-probe.test.mjs` 两 hash 变）**；当前定向 **100/100**（state8 + taskState13 + engine50 + probe29）；累计 5200→5300 **+100** = Phase2A +32 + Phase2B-1 +9 + Phase2B-2 +24 + Phase2C-1 +24（本体 +22 + task-81 +2）+ Phase2C-2 本体 +4 + task-85 回归 +2 + Phase2C-3 +5；历史 task-85 当时 5293→5295 +2（probe 26→28、总 93→95）；历史 Phase2C-2 本体 5289→5293 +4（engine +3、probe +1）；Phase2C-1 本体 5265→5287 +22（taskState 11 / engine +10 / probe +1）；task-81 加固 5287→5289 +2；历史值 5232/32、5241/41/33、5265/65/24/20、5261/61/20、5287/87/11、5289/89/43/25/26/13、5293/93 等保留。
- 回归要求：定向 **100/100**、archtest **20/20**、P5 全量 / build；保持 `data/app.sqlite` 不写入（测试隔离；任务 / 日程读取已初始化后零写）；无真实 LLM / 网络调用（单元测试全 fake；CLI 真实模型仅显式配置）；不返回用户路径；不回归 Phase1.5B 时区 / CAS / 写路径、Phase2A 日程只读、Phase2B-1 严格性 / shadow、Phase2B-2 探针门禁 / 双诊断窗口 / provider 失败 stderr 空、Phase2C-1 只读任务域 / taskState id 标量规则 / 静态断言、Phase2C-2 两域强制先读 / 6 失败码 / 最终回答无内容检测。
- 文档 Agent 已核对：HEAD `e2a2b294`；manifest `cases=5300`、`files` 623；`p5TestFiles=629`；测试声明数 `turn-state` 8 / `turn-task-state` 13 / `turn-engine` **50** / `turn-shadow-probe` **29**；additions 417；`layer-review` 417 entries；loop evidenceLine 310；state31 / tools281 / taskState69 / shadow34；**未运行测试、未声称通过复审**；定向 100/100、archtest 20/20 为 task-91/92 实测口径；P5 全量 / build 待 Lead 实跑。

## 9. Phase 2B-2 / Phase2C-1 / Phase2C-2 适配：手动只读 shadow 探针 CLI（task-74 / task-75 / task-76 修正 / task-77 终校 / task-80 适配 / task-82 / task-84 / task-86 文档；Phase2C-1 已随 `0e80a2a2` 合入；Phase2C-2 已随 `3d5a9420` 合入；task-85 本地 mock HTTP E2E 已随 `994e8e04` 合入（待复审 / 验证）；task-87 已随 `04ea56de` 合入；当前工作树仅 docs task-93（Phase2C-3 真实模型验收补充记录）未提交、待复审；Phase2C-3 已随 `e2a2b294` 合入（待复审 / 验证））

> **范围（Phase2C-2 适配后）**：`scripts/turn-shadow-probe.mjs`（手动 CLI 探针，**Phase2C-2 未改脚本本体**）+ `server/tomorrow/turn-shadow-probe.test.mjs`（**29 tests** = Phase2B-2 24 + Phase2C-1 1 + **Phase2C-2 +1**）；`package.json` `p5TestFiles` **629** 不变；manifest 现 **5300 cases / 623 files**（Phase2C-3 +5：engine +4、probe +1；历史 Phase2C-2 本体 +4）。**探针继承引擎的 Phase2C-2 两域强制先读**：只读一域后忽略强制补读直接 final → `TURN_REQUIRED_READ_MISSING`（新文案），缺域时下一次 `callModel` 的 `toolChoice` 为对象强制缺失工具；**原门禁 / CLI main 双诊断窗口 / provider 失败 stderr 空·exit0 / 安全 report 形状不变**；probe 脚本不进层图、无新增 additions；**无 claimGuard；非生产 / 非自动 A/B / 不接聊天 / 不返回用户路径 / 生产代码不得 import·调用**。

### 9.1 定位 / 只读边界 / 依赖 / CLI main 诊断静默窗口

- **手动探针**：仅开发 / 人工临时验证只读 Turn Engine + shadow 薄入口 + 两域只读；**非生产 shadow hook、非自动 A/B 对比 / 自动评测、非默认启动、不接生产聊天 / 路由 / UI / reply，不把 `content` 当用户可见回复或已生效动作；生产代码不得 import / 调用**。
- **只读数据层来自引擎**：模型只有两个只读工具 `get_calendar_state` / `get_task_state`（loop allowlist；Phase2C-2 两域各需至少成功读一次）；探针自身不写业务、不写文件、不写 DB；读取依赖 `readTurnScheduleState`（→ `eventStore.listScheduleEvents`）与 `readTurnTaskState`（→ `application/tasks.listTasks`）每次新鲜读取；既有 store ensure 首次可能创建 / 初始化 `STORE_DATA_DIR` 空库 / 表——仅对临时隔离 `STORE_DATA_DIR`（或已初始化隔离副本）运行，不指向真实 / 生产 `data/app.sqlite`；读取到的日程 / 任务只作为工具结果回填给模型，**不打印、不落盘**。
- **静态依赖 / 懒加载**：静态 `import` 仅 `node:url`；业务模块按需动态 import 现有 `turnEngine/loop.js`、`turnEngine/shadow.js`、`lib/llm.js`、`readModels/turnState.js`、`turnEngine/taskState.js`。导出函数 `runTurnShadowProbe` **只使用调用方注入的 `callModel` / `readScheduleState` / `readTaskState`**（单测全 fake）；**只有 CLI main 注入真实 `lib/llm.complete` / `readTurnScheduleState` / `readTurnTaskState`**；真实依赖只在配置检查 + 输入校验都通过后才加载；CLI 直接执行仅由 `import.meta.url` 守卫触发；被 import 时不读 stdin / 不写文件 / 不读 DB / 不退出进程。
- **CLI main 诊断静默窗口（task-76 最终；保留）**：`withCliEmitWarningSilenced(run)` **仅**临时把 `process.emitWarning` 置 no-op；`withCliConsoleSilenced(run)` **仅**临时静默 `console.error` / `warn` / `log`；两者 `await run()`、`finally` 无条件恢复（成功 / 抛错）；**仅 CLI main 使用**（外层 emitWarning 包住加载 + 执行；内层 console 包住真实依赖加载 + 真实 `complete` 调用）；**导出 `runTurnShadowProbe` 不静默任何 `process.emitWarning` / `console.*`、不吞并发 warning / console**。
- **探针不是生产安全边界**：只读仍依赖引擎 allowlist（两工具）/ 无写工具 / 无写函数 / 依赖注入 / 静态无写入口 / **两域强制先读**；**不把 system prompt、任何文本检测或探针脚本当作安全边界**；**无 claimGuard / 无内容检测**。

### 9.2 环境门禁 / stdin / 退出码 / stderr（task-76 最终口径，Phase2C-2 不变）

| 项 | 最终口径（按实际代码） |
|---|---|
| **配置门禁** | 需 `DEEPSEEK_API_KEY` 以 `sk-` 开头（与 `lib/llm.js` `hasKey()` 同口径）**且** `REAL_MODEL_ENABLED === '1'`；否则固定 `TURN_SHADOW_PROBE_ERRORS.CONFIG` 到 stderr、**exit 2**、stdout 空、不加载业务模块 / 不读 stdin / 不碰 DB / 不调模型；**不静默回落 mock**；配置错误优先于 stdin；加载真实依赖后用真实 `hasKey()` + env 再复核。 |
| **stdin 大小 / 形状** | 流式按字节计数 **≤64KiB（65536 bytes）**；超限立即中止，固定 `STDIN_TOO_LARGE` + **exit 2**、stdout 空、不回显、不建库、不调模型。单个 JSON 对象（允许 UTF-8 BOM）；仅允许顶层键 **`actor` / `text` / `history` / `nowMs`**，未知顶层键拒绝（`callModel` / `readScheduleState` / `readTaskState` / `maxToolRounds` 等覆盖键拒绝）；`actor` 非空 string ≤256；`text` 非空 string；`history` / `nowMs` 交 `validateReadOnlyTurnInput` 严格校验；坏 JSON / 空 / 仅空白 / 数组 / null / 标量 / 多对象拼接 / 未知键 / 非法字段 → 固定 `INPUT` + **exit 2**、stdout 空、不回显、不建库、不进入模型。 |
| **真实 provider 失败 / 重试 / 超时 / circuit** | `lib/llm.js` 的 `[llm] ...` 原始诊断只在 CLI main 的「真实依赖加载 + 真实 complete 调用」窗口被 `withCliConsoleSilenced` 静默，**不落 stderr**；stdout 仍单行安全 report（典型 `ok:false, code:'TURN_MODEL_FAILED'`、`rounds:0, reads:0, modelCalls:1`），**exit 0、stderr 为空**；不泄漏 `[llm]` / `fetch failed` / provider error / timeout / 网络 / transport / request / circuit / 本地端口 / actor / text / key / 日程或任务 / `events` / `tasks`；不建 `STORE_DATA_DIR`。 |
| **退出码** | **0 = 只要产出 report 即 exit 0**（stdout 一行 JSON；含所有 `report.ok === false` 业务失败：`TURN_*` / 模型·provider 失败 / `SHADOW_FAILED`，以及 Phase2C-2 只读一域 final→`TURN_REQUIRED_READ_MISSING`）；**2 = 未产出 report 的早退 / 失败**：配置缺失 / 输入非法（含 `SHADOW_INVALID_INPUT`，含缺 `readTaskState`）/ stdin 超限 / 核心或真实依赖加载失败 / 探针抛出 / 外层兜底等（stderr 固定文案、stdout 空）。 |
| **stderr 安全** | 早退 / exit 2 仅固定常量（`CONFIG` / `INPUT` / `STDIN_TOO_LARGE` / `FAILED`）；**provider / 模型失败产生 report 时 stderr 为空**；任何情况下不回显 stdin / actor / text / 密钥 / 原始异常 / 堆栈 / 全量日程或任务；exit 2 时 stdout 为空。 |

> **历史说明**：Phase2C-1 当时 probe 测试中“只调 `get_task_state` 一轮即可成功 / 只读一域即可 final”为历史口径，已被 Phase2C-2 两域强制先读取代（见 §11）；原测试已适配为任务先读→对象补读日程→两域齐 final。

### 9.3 输入 / report 契约

- **调用形状**：`runTurnShadowProbe(input = {}, deps = {})`：`input` 为 `{actor, text, history?, nowMs?}`；`deps` 为 `{callModel, readScheduleState, readTaskState, nowMs?}`（不读 env / 文件 / DB / 网络，纯注入；不改 `process.emitWarning` / `console.*`）。`input.nowMs` 优先于注入 `deps.nowMs`；缺省回退注入 `nowMs`（再缺省 `Date.now()`）；系统提示同一时刻。`input` 只从白名单 4 键构建 loop options；注入依赖 / 上限不能被 input 覆盖；`history` 由 loop 清洗（最近 12 条 user/assistant 纯文本，剥 `tool_calls` / system / tool / 其它字段）。
- **返回**：Promise<安全 report>，不抛异常；流程 = `validateReadOnlyTurnInput` 预校验（失败 → 仅 base 的 `SHADOW_INVALID_INPUT` 安全 report，不调用任何依赖；缺 `readTaskState` 同此）→ `shadow.runShadowReadOnlyTurn`（内部再校验并转调 loop；`readTaskState` 随 options 透传）→ 白名单投影；**loop 的 Phase2C-2 两域强制先读 / 对象 `toolChoice` / 缺域 final 拒绝语义原样透传**。
- **成功 report（精确键）**：`{ probeVersion:1, mode:'shadow', readOnly:true, ok:true, content, rounds, reads, modelCalls, toolCalls }`；`toolCalls` 仅审计白名单 `{name, args, ok}`（`name` string、`args` 普通对象浅拷贝、`ok===true` boolean），**不是全量工具读取快照 / 不是日程或任务全量**；**Phase2C-2 后成功 final 需两域均已读**（可能 `reads=2`+；两工具可同轮或分轮），report 仍无日程 / 任务全量；计数经 `safeCount` 非负整数归一。
- **业务失败 report**：`{ probeVersion:1, mode:'shadow', readOnly:true, ok:false, code, message, rounds, reads, modelCalls }`；无 `content` / `toolCalls`；`code` / `message` 来自 loop / shadow 安全失败码与固定安全文案：`TURN_TOOL_NOT_ALLOWED` / `TURN_TOOL_ARGS_INVALID` / `TURN_READ_FAILED`（固定“读取当前日程或任务状态失败，未完成本轮回答。”）/ `TURN_MODEL_FAILED` / **`TURN_REQUIRED_READ_MISSING`（固定“模型未先读取当前日程和任务状态，已拒绝直接作答。”；Phase2C-2 起含只读一域 final）** / `TURN_MAX_TOOL_ROUNDS` / `SHADOW_FAILED`；不回显原始异常 / provider 原始 message / DB 路径 / 密钥。
- **安全 report 不包含**：`actor`、全量日程或任务状态 / `events` / `tasks` / 工具读取快照、原始模型响应 / `usage` / `reasoning` / 密钥、原始异常 / 堆栈 / 入参 / provider 诊断 / 本地端口；report 不返回用户路径，仅离线人工核对；`content` 不是生产回复。
- **失败 shell**：`runTurnShadowProbe` 非法输入（含缺 `readTaskState`）→ base + `SHADOW_INVALID_INPUT` 固定文案（无 content / toolCalls / rounds）；核心加载失败 / shadow 抛出 / 意外异常 → `SHADOW_FAILED` 固定安全文案（作为 report 由 CLI 输出时 exit 0）；CLI 在产出 report 前的加载 / 外层失败 → stderr `FAILED` + exit 2（无 stdout report）；CLI 的 `SHADOW_INVALID_INPUT` → stderr `INPUT` + exit 2；provider / 模型失败产生 report → stdout 安全 report + **exit 0 / stderr 空**。

### 9.4 测试与 counts

- **`server/tomorrow/turn-shadow-probe.test.mjs` 28 tests**（Phase2B-2 24 + Phase2C-1 1 + Phase2C-2 1 + **task-85 本地 mock HTTP E2E 回归 +2**）：
  - **基础 24（Phase2B-2：task-75 20 + task-76 4）**：成功只读一轮 / 工具审计 / 失败码透传 / 敏感不泄漏 / history 清洗 / nowMs / 无真实 DB / 非法输入 / 注入不可覆盖 / 静态边界 / CLI 门禁 / 坏 JSON / 非法字段 / 超 64KiB / import 守卫；真实 provider 失败 CLI → exit0 / stderr 空 / 安全 report；`withCliEmitWarningSilenced` / `withCliConsoleSilenced` 各自只静默目标、成功 / 抛错恢复；导出 `runTurnShadowProbe` 不吞并发 warning / console。**其中首轮 `required` / 后续 `auto` 等断言已按 Phase2C-2 两域覆盖适配**（最终回答前须两域各读一次）。
  - **Phase2C-1 +1（已适配 Phase2C-2）**：`:376` 任务域先读 → 第 2 次请求对象 `toolChoice` 强制补读 `get_calendar_state` → 两域齐后 `auto` final；report 形状不变、不泄漏任务 / 日程全量（原“只调 `get_task_state` 一轮成功”为 Phase2C-1 历史口径，已被 Phase2C-2 取代）。
  - **Phase2C-2 新增 1（`:1308`）**：只读日程后忽略强制补读任务直接 final → `TURN_REQUIRED_READ_MISSING`；固定新文案；第二次请求 `toolChoice` 为对象 `{type:'function',function:{name:'get_task_state'}}`、任务 reader 0 次；`rounds=1, reads=1, modelCalls=2`；report 无 `content` / `toolCalls`，不泄模型原文 / 日程 / 任务。
  - **task-85 E2E 回归 +2（`:1483` / `:1639`）**：本地 127.0.0.1 `node:http` mock provider + spawn 真实 CLI（真实 `lib/llm.complete` + 真实 `readTurnScheduleState` / `readTurnTaskState` + 临时 `STORE_DATA_DIR`）；① 三请求成功链路：第 1 请求 `tool_choice==='required'`（tools 含两工具）→ 只回 `get_calendar_state`；第 2 请求 `tool_choice` 精确对象 `{type:'function',function:{name:'get_task_state'}}`（真实 `POST /chat/completions` 原样序列化）→ 只回 `get_task_state`；第 3 请求 `tool_choice==='auto'` → final；CLI exit0 / stderr 空 / 单行 report `ok:true, rounds:2, reads:2, modelCalls:3, toolCalls` 两工具 + content；assistant.tool_calls ↔ role tool `tool_call_id` 成对；tool 回填 `events` / `tasks` 为真实 reader 读取结果（demo 示例任务）；临时 store 仅有既有 `app.sqlite`；无 actor/text/key/Bearer/任务标题/events/tasks 泄漏；② 第 2 请求忽略对象 `toolChoice` 直接 final → CLI exit0、stderr 空、单行 report `ok:false, code:'TURN_REQUIRED_READ_MISSING'`、新两域文案、`rounds:1, reads:1, modelCalls:2`、无 `content` / `toolCalls`、无 actor/text/key/原文/任务标题/events/tasks 泄漏；仅 `app.sqlite` 初始化。**这是本地 mock E2E（真实 CLI / lib/llm / 两个真实 reader；provider 为测试进程内 127.0.0.1 mock，不访问外部网络）；真实外部 provider 未纳入 CI / 非必测门槛**（详见 §12）。
- **counts**：shadow-probe **29** + turn-engine **50** + turn-state **8** + turn-task-state **13** = 定向 **100/100**；archtest **20/20**；manifest **5300 / 623**（当前 Phase2C-3 5295→5300 **+5**：engine 46→50 +4、probe 28→29 +1；仅 turn-engine.test.mjs / turn-shadow-probe.test.mjs 两 hash 变；files 623 不变；历史 Phase2C-2 本体 5289→5293 +4：engine +3 / probe +1；历史 task-85 回归 5293→5295 +2（probe 26→28，总 93→95））；patterns **629**；additions **5 文件 / size 417**；layer-review **417 entries**；evidence **state31 / tools281 / loop310 / taskState69 / shadow34**；P5 全量 / build 待 Lead 实跑；HEAD **`e2a2b294`**（Phase2C-2 已合入；task-81 `0ed08911`、Phase2C-1 `0e80a2a2` 已合入）；**task-85 已随 `994e8e04` 合入（待复审 / 验证）；task-87 已随 `04ea56de` 合入；当前工作树仅 docs task-93（Phase2C-3 真实模型验收补充记录）未提交、待复审；Phase2C-3 已随 `e2a2b294` 合入（待复审 / 验证）；回归（`turn-shadow-probe.test.mjs` +2 本地 mock HTTP E2E；manifest 5293→5295，仅测试 hash / cases；总 93→95）**；历史值 5265 / 65 / 24 / 20、5241 / 41 / 33、5232 / 32、5287 / 87 / 11、5289 / 89 / 43 / 25、5293 / 93 / 26 等保留。

## 10. Phase 2C-1：只读任务域（`taskState.js` / `get_task_state` / 两 reader 必填 / loop·shadow·probe 适配）（task-78 / task-79 / task-80 + task-81 加固 / task-82 文档；Phase2C-1 已随 `0e80a2a2` 合入；task-81 加固已随 `0ed08911` 合入；当前 Phase2C-2 见 §11）

> **状态与范围**：**Phase2C-1 = 只读任务域**——L4 `turnEngine/taskState.js`（`readTurnTaskState`）+ `tools.js` 第二只读工具 `get_task_state` + `loop.js` 两 reader 必填 / shadow/probe 适配 `readTaskState`；**task-81 加固 = taskState 脏 id 标量规则 + 已有源码静态只读边界测试 + 脏 id 测试**。**Phase2C-1 已随 `0e80a2a2` 合入；task-81 已随 `0ed08911` 合入、Phase2C-2 已随 `3d5a9420` 合入（均待复审 / 验证）**；task-85 已随 `994e8e04` 合入（待复审 / 验证）；task-87 已随 `04ea56de` 合入；当前工作树仅 docs task-93（Phase2C-3 真实模型验收补充记录）未提交、待复审；Phase2C-3 已随 `e2a2b294` 合入（待复审 / 验证）； 已随 `994e8e04` 合入（待复审 / 验证）；task-87 已随 `04ea56de` 合入；当前工作树仅 docs task-93（Phase2C-3 真实模型验收补充记录）未提交、待复审；Phase2C-3 已随 `e2a2b294` 合入（待复审 / 验证）。**仍只读、无写工具、不接生产 / 不自动启动 / 不调真实 LLM（除显式配置 CLI）/ 不读写生产 DB / 不返回用户路径；无 claimGuard**。
>
> **历史首读口径（Phase2C-1 当时；已被 Phase2C-2 §11 取代）**：Phase2C-1 当时首轮 `required` **任一允许只读工具成功读一次即可**、后续 `auto`、只读一域可 final、只调 `get_task_state` 一轮可成功；**Phase2C-2 起必须 `scheduleRead && taskRead` 两域各至少成功读一次才可 final，缺域对象 `toolChoice` 强制补读**；本节保留任务域 / 工具 / 读取模型 / 测试基线，首读旧口径仅作历史。

### 10.1 `turnEngine/taskState.js`（L4 只读任务状态读取模型；`:69`）

- **已有源码静态只读边界测试（`turn-task-state.test.mjs:562`）**：读取 `taskState.js` 去注释后的可执行代码，断言唯一静态 import 逐字为 `import { listTasks } from '../application/tasks.js';`；唯一模块说明符 `../application/tasks.js`；无 `export ... from` / `require()` / 动态 `import()` / `import.meta` / `createRequire`；仅导出 `readTurnTaskState` 单行签名；`listTasks(actor, limit + 1)` 仅调用一次；无写函数 / 任务写方法 / 写动作词 / `fs`·DB·network·SQL·`process.env`·`eval`/`Function`·`globalThis` 等。**`taskState.js` 已在当前静态断言覆盖内，不再有“仅代码 / 人工核对 / 静态断言缺口”口径。**
- **签名 / 来源**：`readTurnTaskState(actor, { nowMs = Date.now(), limit = 50 } = {})`；唯一读依赖是 `application/tasks.js` 的 **`listTasks(actor, limit + 1)`**（真实任务读口：storeForOwner(actor).tasks.list → projectTask → withTaskMemoryRefs）；本模块不 import 任何写函数、不调 create / update / remove / claim，只做白名单投影。
- **读取口径**：每次调用重新走真实 SQLite 新鲜读取，无缓存 / 无跨调用快照；**返回当前 actor 的全部任务**（含 `pending` / `done` / `cancelled` 等；不按状态过滤）；顺序沿用 store **rowid DESC（最新在前）**；authn 账号模式按 actor 分区，demo / 旧模式沿用 store 单 owner；**已初始化后读取零写入**；读取异常原样上抛、不吞成空列表。
- **返回形状**：`{ ok:true, readAt, timeZone:'Asia/Shanghai', tasks, hasMore, returned, limit }`；`hasMore = rows.length > limit`（limit+1 探测）；`tasks` 最多 limit 条；`readAt = new Date(nowMs).toISOString()`（nowMs 只用于 readAt，不参与过滤）。
- **tasks 仅 10 键白名单（task-81 加固标量规则）**：`id, title, status, disposition, dueAt, completedAt, updatedAt, createdAt, projectId, version`；**无** `description / result / checkpoint / summary / prompt / labels / outputFiles / owner / leaseToken / workerId / memoryRefs` 等正文 / 内部 / 凭据字段。
  - **`id`**：仅**非空 string**（`trim()` 后非空）**原值保留、不 trim / 不改写**；对象 / 数组 / 数字 / 布尔 / 空串 / 纯空白 / null 等脏 id **一律 `null`**，**不透传复合对象 / 数组秘密**。
  - `title`：仅 string，否则回退 `name`（仅 string），再否则 null；`status`：仅 string 否则 null；`disposition`：非空 string 保留，否则 `pending`；`dueAt`：仅 number（epoch 毫秒）或 string → ISO 8601 UTC，其余 null；`completedAt` / `updatedAt` / `createdAt`：仅 string 可解析 → ISO，否则 null；`projectId`：非空 string 否则 null；`version`：安全正整数 ≥1 否则 null；**对象 / 数组等任何字段值都不进入输出**；返回值新建对象 / 数组、**不共享可变引用**。
  - **对应测试 `:603`**：脏 id 对象 / 数组 / 数字 / 空串 / 布尔 / null → `id=null` 且不泄密；正常 string id 原样保留；其余字段只保留安全标量；limit+1 fake calls（`limit=2` → 调用 `['owner',3]`、`hasMore=true`、只返前 2 条且 id 仍 null）。
- **入参校验 / 错误码（fail-closed，校验先于读库）**：`actor` 非空 string（否则 TypeError `TURN_TASK_STATE_INVALID_ACTOR`）；`limit` 1..50 整数（否则 RangeError `TURN_TASK_STATE_INVALID_LIMIT`，不 clamp）；`nowMs` 有限且可构造合法 Date（否则 RangeError `TURN_TASK_STATE_INVALID_NOW`）。
- **测试 13**（`turn-task-state.test.mjs`；Phase2C-1 新增 11 + task-81 加固 +2：源码静态只读边界 `:562`、脏 id 防护 `:603`；真实临时 SQLite）：空库默认；两 owner 隔离 + 全量任务 + 白名单排除 + 零写；id 标量规则；字段投影；limit / hasMore；默认 50 / 上限 50 / 51 条；非法 limit；非法 actor / nowMs；新鲜读取；不共享可变引用；已初始化后读前后零写；读取失败原样上抛。

### 10.2 `tools.js`：`get_task_state` 第二只读工具（`:281`）

- **名称 / schema**：`TURN_TASK_READ_TOOL_NAME = 'get_task_state'`；`TURN_READ_TOOLS` 深度冻结为**两个只读工具** `get_calendar_state` / `get_task_state`；同 schema：`query` 可选 string ≤80、`limit` 可选 integer 1..50 默认 20、`additionalProperties:false`；`isTurnReadToolName` 仅精确匹配两名称（无别名 / 大小写 / trim 宽容）。
- **任务分支行为**：参数校验同口径；query 按任务 `title`（兼容仅带 `name` 的快照）**大小写不敏感子串**过滤；固定向 `readTaskState(actor,{nowMs,limit:50})` 要 50 条后过滤 / `limit` 截断；`hasMore = matched.length > parsed.limit || snapshot.hasMore === true`；`TURN_TASK_FIELDS` 10 键白名单（同上；**id 仅非空 string 原值保留，脏 id→null；其余仅安全标量**）；任务读取抛错 / 非对象 / `ok !== true` / `tasks` 非数组 → `{ok:false, code:'TURN_READ_FAILED', message:'读取当前任务状态失败。'}`；空 tasks 合法。
- **写 / 未知 / 两 reader**：`task_create` / `task_complete` / 未知 / 变体名称 → `TURN_TOOL_NOT_ALLOWED`，**0 读取（两 reader 均不触发）**、不解析参数；`executeReadOnlyTurnTool` 上下文**必须同时注入 `readScheduleState` 与 `readTaskState`**（缺任一 → `TypeError`，0 读取）；`actor` / `nowMs` 只来自注入上下文，模型 args 不能覆盖；**无写函数 / 零 import**（Phase2C-2 未改 tools.js）。

### 10.3 `loop.js`：两 reader 必填 / 首读口径历史 / 当前 Phase2C-2 见 §11

- **两 reader 同为必填**：`readScheduleState` 与 `readTaskState` 均为必填函数；`validateReadOnlyTurnInput`（`:238`）/ `runReadOnlyTurn`（`:310`）缺任一 / 非函数 → `TypeError`（固定中文、0 依赖）；旧调用只传 `readScheduleState` 被拒绝；`shadow.runShadowReadOnlyTurn` / probe 缺 `readTaskState` → `SHADOW_INVALID_INPUT`（不调用依赖 / 不回显入参）；`shadow` 将 `readTaskState` 随 options 透传给 loop；两 reader 均传给 `executeReadOnlyTurnTool`。
- **Phase2C-1 历史首读语义（已被 Phase2C-2 取代）**：当时首轮 `required` 任一允许只读工具成功读一次即可、后续 `auto`、只读一域可 final、只调 `get_task_state` 一轮可成功；**现行（Phase2C-2，§11）必须 `scheduleRead && taskRead` 两域各成功读至少一次才可 final；缺域对象 `toolChoice` 强制补读；只读一域 final → `TURN_REQUIRED_READ_MISSING`**；旧“只读一域可成功”的测试已适配 / 标记历史。
- **6 失败码不变**：`TURN_TOOL_NOT_ALLOWED` / `TURN_TOOL_ARGS_INVALID` / `TURN_READ_FAILED` / `TURN_MODEL_FAILED` / `TURN_REQUIRED_READ_MISSING` / `TURN_MAX_TOOL_ROUNDS`；无 `TURN_WRITE_CLAIM_BLOCKED`；最终回答仍原样返回、不做内容检测。
- **prompt**：Phase2C-2 起规则更新为 8 条（任何回答前两域各成功一次；只读一域被拒；可同轮并行 / 分轮；缺域系统强制补读不得忽略；详见 §5.5 / §11）；`nowMs` 安全范围、UTC ISO + 上海墙钟不变。
- **严格性保留**：`response.ok` 严格、出站深拷贝、严格 actor / nowMs、历史清洗 / 轮数 / 调用数上限；返回形状不变（成功含 `toolCalls` 日志；失败无 content）。

### 10.4 `shadow.js` / `scripts/turn-shadow-probe.mjs` 适配

- **`shadow.js`**：仍 L4 仅 import `./loop.js`；`runShadowReadOnlyTurn(options)` 先 `validateReadOnlyTurnInput` 再转调 `runReadOnlyTurn`，**`readTaskState` 随 options 原样透传**；缺 `readTaskState` → `SHADOW_INVALID_INPUT`；业务结果 / 失败透传 + 后置 `{mode:'shadow', readOnly:true}`；`SHADOW_FAILED` 运行时异常壳、无内容检测 / 无写 / 不接生产不变；evidenceLine 仍 **34**；**Phase2C-2 起继承两域强制先读 / 对象 toolChoice / 缺域 final 拒绝**。
- **`scripts/turn-shadow-probe.mjs`**：导出 `runTurnShadowProbe` 依赖 `readTaskState`（与 `readScheduleState` 一样由调用方注入，单测全 fake）；CLI main `loadRealProbeDeps` 真实懒加载 `turnEngine/taskState.js` 的 `readTurnTaskState` 并注入；`buildProbeOptions` 透传 `deps.readTaskState`；`input` 白名单仅 `actor/text/history/nowMs`；**原门禁 / stdin ≤64KiB / 退出码 / CLI main 双诊断窗口 / provider 失败 stderr 空·exit0 / 安全 report 形状全部不变**；**Phase2C-2 未改脚本本体**，测试适配两域强制先读（详见 §9.4：原任务先读测试改为对象补读日程；新增只读日程后忽略强制补读 final→`TURN_REQUIRED_READ_MISSING`；probe tests 25→26）。

### 10.5 测试 / 架构 / counts / 状态（Phase2C-1 基线 + 当前 Phase2C-2 合计）

- **测试**：`turn-task-state.test.mjs` **13**；`turn-state.test.mjs` **8**；`turn-engine.test.mjs` **50**（Phase2C-2 +3）；`turn-shadow-probe.test.mjs` **29**（Phase2C-2 +1 + **task-85 本地 mock E2E +2**）；总定向 **100/100**（loop/tools 与 probe 常规单元测试全 fake；turn-state / turn-task-state 真实临时 SQLite；**probe 29 中 2 条本地 mock HTTP E2E：spawn 真实 CLI + 真实 `lib/llm` + 两个真实 reader + 临时 STORE；provider 为本地 127.0.0.1 mock，无真实外部网络 / 无真实外部 provider**）。
- **架构 / 证据**：`fiveLayers.mjs` additions **5 文件**（state3 / tools4 / loop4 / taskState4 / shadow4；**size 417**）；`layer-review.json` **417 entries**；evidenceLine **state31 / tools281 / loop310 / taskState69 / shadow34**（loop 267→310 为 Phase2C-2；其余不变）；`scripts/turn-shadow-probe.mjs` 不进层图；无 claimGuard 层登记。
- **counts**：manifest **5300 cases / 623 files**（当前 Phase2C-3 **5295→5300 +5**：engine 46→50 +4、probe 28→29 +1；仅 `turn-engine.test.mjs` / `turn-shadow-probe.test.mjs` 两 hash 变，loop.js / readers / manifest 其它 hash 不变；files 623 不变；历史 Phase2C-2 本体 5289→5293 +4：engine +3、probe +1；历史 task-85 回归 5293→5295 +2：probe 26→28，总 93→95）；patterns **629**；`p5TestFiles` 不变；**Phase2C-1 增量 5265→5289 +24**（本体 +22 + task-81 加固 +2）；**Phase2C-2 增量 = 本体 +4 + task-85 回归 +2 = +6（历史）**；**Phase2C-3 增量 +5（engine +4、probe +1；总 95→100）**；当前 5265→5300 **+35**；累计 5200→5300 **+100**；历史 5232/32、5241/41/33、5265/65/24/20、5261/61/20、5287/87/11、5289/89/43/25、5293/93/26 保留。
- **状态**：HEAD **`e2a2b294`**（Phase2C-2 已合入；task-81 `0ed08911`、Phase2C-1 `0e80a2a2`、Phase2B-2 `6c91f398`、Phase2B-1 `1e0c6985`、Phase2A `f9ca8e68` 已合入）；**task-85 已随 `994e8e04` 合入（待复审 / 验证）；task-87 已随 `04ea56de` 合入；当前工作树仅 docs task-93（Phase2C-3 真实模型验收补充记录）未提交、待复审；Phase2C-3 已随 `e2a2b294` 合入（待复审 / 验证）；本地 mock HTTP E2E 回归（仅 `turn-shadow-probe.test.mjs` +2 tests / `scripts/p5-manifest.json` hash+cases；无生产代码 / loop.js / reader 改动）**；archtest 20/20、定向 100/100 为 task-86 / Lead 实测口径；P5 全量 / build 待 Lead 实跑；**仍非生产接入、仍只读（日程 + 任务两域，无任何写工具 / 写操作）；真实外部 provider 未纳入 CI；真实聊天未做；无 claimGuard**。

## 11. Phase 2C-2：两域强制先读 + 对象 `toolChoice` 强制补读（task-83 实现 / task-84 / task-86 文档；已随 `3d5a9420` 合入；待复审 / 验证）

> **状态与范围**：**Phase2C-2 已随 `3d5a9420` 合入（待复审 / 验证）**；HEAD **`e2a2b294`**（task-81 `0ed08911` 已合入；Phase2C-1 已随 `0e80a2a2` 合入）；**task-85 已随 `994e8e04` 合入（待复审 / 验证）；task-87 已随 `04ea56de` 合入；当前工作树仅 docs task-93（Phase2C-3 真实模型验收补充记录）未提交、待复审；Phase2C-3 已随 `e2a2b294` 合入（待复审 / 验证）；历史 task-85 本地 mock HTTP E2E 回归（`turn-shadow-probe.test.mjs` 26→28 tests；manifest 5293→5295 +2；总 93→95）**；不写成已通过复审 / 已提交 / 已上线。**仅改只读循环的“先读”契约**：任何最终回答前 `get_calendar_state` 与 `get_task_state` 必须**各成功读取至少一次**（`scheduleRead && taskRead`）；缺域用**对象 `toolChoice`** 强制补读；只读一域 final→`TURN_REQUIRED_READ_MISSING`；模型忽略强制补读 fail-closed；失败码仍 **6 个**；最终回答仍**仅校验非空字符串并原样返回、无任何内容检测**。工具面 / 两 reader 必填 / taskState / shadow 透传 / probe 门禁·双诊断窗口·provider stderr 空·report 形状均不变；无新增失败码、无新工具、无新表 / 迁移、仍只读、非生产、无 claimGuard。完整循环契约见 §5，测试见 §8.1。

- **两域覆盖状态**：`runReadOnlyTurn` 维护 `scheduleRead` / `taskRead`（初值 false）；每成功执行一个工具调用后按**工具名**置位：`get_calendar_state` → `scheduleRead=true`，`get_task_state` → `taskRead=true`（`loop.js:460-461`）；读取失败不置位且 `TURN_READ_FAILED` 立即停止；`reads` 计数仍为成功读取总数（两域齐时 ≥2）。
- **`toolChoice` 每轮重算（`selectToolChoice(firstCall, scheduleRead, taskRead)`，内部 `:292`；每轮调用点 `:322`）**：

| 时机 / 状态 | `toolChoice` |
|---|---|
| **首轮（`modelCalls === 0`）** | `'required'` |
| 非首轮，两域都未读 | `'required'` |
| 已读日程、**缺任务**（`scheduleRead && !taskRead`） | 对象 `{type:'function', function:{name:'get_task_state'}}` |
| 已读任务、**缺日程**（`taskRead && !scheduleRead`） | 对象 `{type:'function', function:{name:'get_calendar_state'}}` |
| **两域都已成功读取** | `'auto'`（仍带 `TURN_READ_TOOLS` 两工具 / `temperature:0`，上限内允许额外只读） |

- 每次 `callModel` 请求仍为 `{messages, tools: TURN_READ_TOOLS, toolChoice, temperature: 0}`；`toolChoice` 每轮按最新覆盖重算（每轮执行后更新），不存在“首轮后一律 auto”；两工具可**同轮并行**（如首轮同时调用两工具）或**分轮**；每轮整批先校验再读取，任一非法 / 写工具整批 0 读取；每次工具调用新鲜调用对应 reader；两个 reader 必填、注入 / 校验 / 严格性 / 历史 / 轮数上限均保留。
- **最终回答门（`rawToolCalls.length === 0`；`loop.js:351-361`）**：仅当 **`scheduleRead && taskRead`** 才允许进入 final；否则（首轮直接答、只读一域、重复只读同一域、忽略强制补读直接 final、自称已读 / 已写）→ **`TURN_REQUIRED_READ_MISSING`**，固定文案 **“模型未先读取当前日程和任务状态，已拒绝直接作答。”**（`:355`），**无 `content`、无额外模型调用、不自动重试**；两域齐后 `content` 非空字符串才成功（否则 `TURN_MODEL_FAILED`）；**最终回答仍原样返回、不做写入声明 / 内容检测（无 claimGuard）**。
- **忽略强制补读 fail-closed**：缺任务域时模型直接 final → `TURN_REQUIRED_READ_MISSING`（缺域未被补读、不会放行）；模型持续只调用已读的 `get_calendar_state`（忽略对象指定的 `get_task_state`）→ 每轮仍被强制对象 `get_task_state`，不会把重复读日程当作覆盖任务；触达 `maxToolRounds` 仍要工具 → **`TURN_MAX_TOOL_ROUNDS`**（无 content）；对称：仅任务已读时忽略强制 `get_calendar_state`、持续只调任务 → 同样 `TURN_MAX_TOOL_ROUNDS`；两域都缺且持续要工具 / 超限同理 `TURN_MAX_TOOL_ROUNDS`；6 失败码与其余错误语义不变（`TURN_TOOL_NOT_ALLOWED` / `TURN_TOOL_ARGS_INVALID` / `TURN_READ_FAILED` / `TURN_MODEL_FAILED` / `TURN_REQUIRED_READ_MISSING` / `TURN_MAX_TOOL_ROUNDS`）。
- **system prompt（`:160`，规则 1–8）**：新增 / 明确——任何用户问题回答前必须分别成功调用 `get_calendar_state` 与 `get_task_state` 各至少一次；只读一个域就作答会被拒绝，不得在缺任一域时给最终回答；两工具可同轮并行或分轮调用；缺某个域时系统会强制指定补读对应工具，不得忽略；其余只读 / 禁写 / 只读告知 / 不猜 / 仅两工具 / 不泄内部规则保留；**prompt 不是安全边界，确定性两域门 + 对象 toolChoice + 失败码兜底**。
- **测试（Phase2C-2 当时 +3 engine / +1 probe；合计 93；task-85 +2 见 §12）**：`turn-engine.test.mjs` 46：新增 `:3039`（日程先读→对象强制任务→两域齐 auto final）、`:3089`（只读一域 final 两向均 `TURN_REQUIRED_READ_MISSING`；0 额外模型调用、无 content）、`:3112`（忽略强制补读：缺任务域直接 final→`TURN_REQUIRED_READ_MISSING`；持续只调已读日程→`TURN_MAX_TOOL_ROUNDS`；对称只调任务→`TURN_MAX_TOOL_ROUNDS`；均无 content）；原任务先读测试 `:1349`、shadow `:2774` 适配为“任务先读→对象强制日程→两域齐 auto final”。`turn-shadow-probe.test.mjs` 26：原 Phase2C-1 任务先读测试 `:376` 适配为对象补读日程；新增 `:1308`（只读日程后忽略强制补读任务直接 final→`TURN_REQUIRED_READ_MISSING`；第 2 次请求对象 `get_task_state`、task reader 0 次、`rounds=1, reads=1, modelCalls=2`、无 content / toolCalls、不泄原文 / 日程 / 任务）。`turn-state.test.mjs` 8 / `turn-task-state.test.mjs` 13 不变。
- **架构 / counts / 状态**：`loop.js` 导出行 `validateReadOnlyTurnInput` `:219→238`、`runReadOnlyTurn` `:267→310`（evidenceLine **310**）；`buildTurnSystemPrompt` `:160`、`selectToolChoice` `:292`（内部）；tools `:281` / taskState `:69` / shadow `:34` / state `:31` 不变；additions **5 文件 / size 417**、layer-review **417 entries** 不变（loop 条目 responsibility / evidenceLine 更新）；manifest **当前 100/100：Phase2C-3 +5（engine 46→50 +4、probe 28→29 +1）；manifest 5295→5300 +5，仅 turn-engine.test.mjs / turn-shadow-probe.test.mjs 两 hash 变；总 100=state8+taskState13+engine50+probe29；历史 Phase2C-2 本体 5289→5293 +4（engine+3, probe+1）；历史 task-85 E2E 回归 5293→5295 +2（probe 26→28，总 93→95）、files **623** 不变、patterns **629** 不变；`p5TestFiles` 629 不变；Phase2C-2 当时总定向 **89→93/93**（probe25→26，增量 +4）；task-85 后 **93→95/95**（probe 26→28，+2）；Phase2C-3 后 **95→100/100**（probe28→29 +1、engine 46→50 +4；manifest 5295→5300 +5）；累计 5200→5300 **+100**（= Phase2A +32 + Phase2B-1 +9 + Phase2B-2 +24 + Phase2C-1 +24 + Phase2C-2 本体 +4 + task-85 +2 + Phase2C-3 +5）；历史值 5265/65/24/20、5241/41/33、5232/32、5287/87/11、5289/89/43/25 保留；P5 全量 / build 待 Lead 实跑（当前定向 100/100、archtest 20/20 已实测）；**仍只读（日程 + 任务两域；无写工具 / 无任务写操作）、不接生产聊天 / 路由 / UI / reply、不自动启动、不调真实 LLM（除显式配置 CLI）、不读写生产 DB、不返回用户路径；无 claimGuard；自动化/CI 真实 LLM E2E 与真实聊天未做；Lead 手动真实模型验收见 PHASE2A §13**。

## 12. Phase 2C-2 回归：本地 mock HTTP E2E（task-85 实现 / task-86 文档；已随 `994e8e04` 合入；task-87 已随 `04ea56de` 合入；当前工作树仅 docs task-93（Phase2C-3 真实模型验收补充记录）未提交、待复审；Phase2C-3 已随 `e2a2b294` 合入（待复审 / 验证））

> **状态与范围**：**Phase2C-2 已随 `3d5a9420` 合入（待复审 / 验证）**；HEAD **`e2a2b294`**（task-85 本地 mock E2E 已合入；task-81 `0ed08911`、Phase2C-1 `0e80a2a2` 已合入）。**task-85 当时仅改 `server/tomorrow/turn-shadow-probe.test.mjs`（26→28 tests）与 `scripts/p5-manifest.json`（cases 5293→5295 +2、该测试 hash；files 623 / patterns 629 / `p5TestFiles` 629 不变；总 93→95）；已随 `994e8e04` 合入（待复审 / 验证）；task-87 已随 `04ea56de` 合入；当前工作树仅 docs task-93（Phase2C-3 真实模型验收补充记录）未提交、待复审；Phase2C-3 已随 `e2a2b294` 合入（待复审 / 验证）**；无生产代码 / `loop.js` / readers / `tools.js` / `taskState.js` / `shadow.js` / `turn-shadow-probe.mjs` 改动；**不写成已通过复审 / 已提交 / 已上线**。这是**本地 mock HTTP E2E**：测试进程内起 `127.0.0.1` 随机端口 `node:http` mock provider，spawn 真实 `scripts/turn-shadow-probe.mjs` CLI，经**真实 `lib/llm.complete` + 真实 `readTurnScheduleState` / `readTurnTaskState` + 临时 `STORE_DATA_DIR`** 走完整链路，验证 Phase2C-2 对象 `toolChoice` **经真实 HTTP 序列化后原样到达 wire**及忽略强制补读的 fail-closed。**非外部网络 / 非真实外部 provider**；真实外部 provider 未纳入 CI、非必测门槛（Lead 另有手动真实模型探针，非 CI 必测；不写成已通过 / 已上线）。**无 claimGuard；仍只读、无写工具、不接生产聊天 / 路由 / UI / reply / 不默认启动 / 不返回用户路径。**

- **新增测试 2 条（`turn-shadow-probe.test.mjs` 26→28；总四文件 8 + 13 + 46 + 28 = 100/100）**：
  1. **`:1483` 三请求成功链路（对象 `toolChoice` 固化）**：临时 demo STORE + mock provider；mock 第 1 请求仅回 `get_calendar_state` tool_call，第 2 请求仅回 `get_task_state` tool_call，第 3 请求回最终内容。断言：
     - 真实 CLI 恰好发出 **3 次**模型请求；每次 `POST /chat/completions`、`Authorization: Bearer <key>`、`model:'deepseek-chat'`、`stream:false`、`temperature:0`、`tools` 恰含两工具；第 1 请求 `tool_choice` 为字符串 **`'required'`**（messages 仅 system/user），第 2 请求 `tool_choice` **精确等于对象 `{type:'function',function:{name:'get_task_state'}}`**（`typeof object`、非数组、非 `'required'`/`'auto'`；messages 为 system/user/assistant/tool，含第 1 轮 `assistant.tool_calls` 与 `role:'tool'` 回填且 `tool_call_id` 成对），第 3 请求 `tool_choice==='auto'`（messages 含两轮 tool 回填）；tool 结果 `events` / `tasks` 来自真实 reader（临时 STORE 既有 demo 任务 `DEMO_TASK_TITLES` 可见于 task 工具结果）；calendar 结果不含 tasks、task 结果不含 events；
     - CLI **exit 0 / stderr 空 / 单行 stdout report**：`{probeVersion:1, mode:'shadow', readOnly:true, ok:true, content: finalContent, rounds:2, reads:2, modelCalls:3, toolCalls:[{name:'get_calendar_state',args:{},ok:true},{name:'get_task_state',args:{},ok:true}]}`；
     - report 无 `events` / `tasks` / `actor`；stdout+stderr 不含 actor / text / key / `Bearer ` / `app.sqlite` / `STORE_DATA_DIR` / `events` / `tasks` / `readTurnScheduleState` / `readTurnTaskState` / demo 任务标题；
     - 临时 store 被真实 reader 访问并仅初始化既有 `app.sqlite`（目录仅 `['app.sqlite']`）。
  2. **`:1639` 忽略对象 `toolChoice` 直接 final（fail-closed）**：mock 第 1 请求回 `get_calendar_state` tool_call，第 2 请求忽略对象指定的 `get_task_state` 直接返回 final 内容（含 `SECRET_IGNORED_FINAL...`）。断言：真实 CLI 仍恰好 2 次请求；第 1 请求 `tool_choice==='required'`，**第 2 请求仍为对象 `{type:'function',function:{name:'get_task_state'}}`**（非 required/auto；messages 含第 1 轮 tool 回填、calendar 结果 `ok:true` / events 数组 / 不含 tasks）；CLI **exit 0 / stderr 空 / 单行 stdout report**：`{probeVersion:1, mode:'shadow', readOnly:true, ok:false, code:'TURN_REQUIRED_READ_MISSING', message:'模型未先读取当前日程和任务状态，已拒绝直接作答。', rounds:1, reads:1, modelCalls:2}`；**无 `content` / 无 `toolCalls`**；stdout+stderr 不含 actor / text / key / `Bearer ` / ignoredFinal / `app.sqlite` / `events` / `tasks` / demo 任务标题；临时 store 仅既有 `app.sqlite`（task 域未读取，仅 calendar 域触发既有 eventStore ensure）。
- **验证边界 / 非目标**：本地 mock provider 仅绑定 `127.0.0.1` 随机端口、`DEEPSEEK_BASE_URL` 指向该本地 mock（`mockCliEnv` 以 `DEEPSEEK_API_KEY` + `REAL_MODEL_ENABLED=1` + 临时 `STORE_DATA_DIR` 驱动真实 CLI）；**不访问外部网络、不调用真实外部 provider、不读 / 写生产 DB、不产生外部副作用**；验证的是真实 CLI / `lib/llm.complete` 的 HTTP 请求体（`tool_choice` 序列化）/ 两真实 reader / report 安全投影 / exit 行为，不是外部 provider 质量或可用性验证；**真实外部 provider 两工具流程未纳入 CI，不是必测门槛**（另有 Lead 手动真实模型探针，非 CI；不写成已通过 / 已上线）。常规 loop / tools / probe 单元测试仍全 fake；turn-state / turn-task-state 真实临时 SQLite；仍只读、无写工具、不接生产、无 claimGuard；6 失败码不变；最终回答无内容检测。
- **计数 / 架构 / 状态**：历史 task-85 当时 `turn-shadow-probe.test.mjs` **26→28（+2）**；turn-engine 46、turn-task-state 13、turn-state 8 → 总定向 **93→95/95**；manifest **5293→5295（+2）/ files 623 不变**、patterns 629 不变（仅 probe test hash / cases；loop.js / readers 无改动）；**当前 Phase2C-3 后：probe 29、engine 50、taskState 13、state 8 → 总 **95→100/100**；manifest **5295→5300 +5**（engine +4、probe +1；仅 turn-engine.test.mjs / turn-shadow-probe.test.mjs 两 hash 变）；additions **5 文件 / size 417**、layer-review **417 entries**、evidence **state31 / tools281 / loop310 / taskState69 / shadow34** 均不变；archtest 20/20；P5 全量 / build 待 Lead 实跑；**Phase2C-2 本体 +4（89→93） + task-85 回归 +2（93→95） = +6**；累计 5200→5300 **+100**；历史 5265/65/24/20、5241/41/33、5232/32、5287/87/11、5289/89/43/25、5293/93/26 保留；**HEAD `e2a2b294`（Phase2C-2 已合入）；task-85 已随 `994e8e04` 合入（待复审 / 验证）；task-87 已随 `04ea56de` 合入；当前工作树仅 docs task-93（Phase2C-3 真实模型验收补充记录）未提交、待复审；Phase2C-3 已随 `e2a2b294` 合入（待复审 / 验证）；回归（probe test + manifest）待复审 / 未提交；不写成已通过复审 / 已提交 / 已上线；仍只读、非生产接入、无 claimGuard**。

## 13. Phase 2C-2 / 2C-3 真实模型验收补充记录（Lead 手动真实模型，非 CI / 非自动化；task-87 / task-93 记录）

> **性质 / 状态**：**Lead 手动真实模型验收补充证据（非 CI、非自动化、非必测门槛）**。**当前 HEAD `e2a2b294`**（task-85 本地 mock E2E 已合入；Phase2C-2 已随 `3d5a9420` 合入；task-81 `0ed08911`、Phase2C-1 `0e80a2a2` 已合入；均待复审 / 验证）；**task-87 已随 `04ea56de` 合入；当前工作树仅 docs task-93（Phase2C-3 真实模型验收补充记录）未提交、待复审；Phase2C-3 已随 `e2a2b294` 合入（待复审 / 验证）**。**未改代码 / manifest / test / package；计数仍 100/100（state8 + taskState13 + engine50 + probe29）、manifest 5300/623、files 623、patterns 629、additions 5/417、layer-review 417 entries、evidence state31/tools281/loop310/taskState69/shadow34 均不变**。**不写成“已通过生产 shadow / 已实现 A/B 对比 / 已上线 / 统计显著 / 已通过复审 / 已提交”；不写真实密钥 / 模型 / 端点；无生产数据修改。** 本节仅为一次手动运行的结果摘要；原始日志未入仓；真实模型输出非确定、不可复现于 CI。

### 13.1 隔离临时 store 的手动 CLI 探针（真实模型）

- **时间**：约 **2026-12-18 凌晨 Asia/Shanghai**（对应约 11:24 PST / 19:24Z 左右）。
- **命令 / 环境**：手动运行 `node --env-file=.env.local scripts/turn-shadow-probe.mjs`；`STORE_DATA_DIR` 指向 `C:\todaycap\tmp` 下独立临时目录（如 `turn-shadow-live-8838568f`，仅写临时 `app.sqlite`），并覆盖 `STORE_BACKEND=sqlite`、`TOMORROW_AUTHN_ENABLED=0`、`TOMORROW_DEMO_SESSION=1`；stdin 输入 `{actor:'shadow-live-probe', text:'我明天有什么日程？任务里有哪些事？', history:[]}`。**probe 的 `STORE_DATA_DIR` 指向临时目录、未指向生产库（无法独立排除外部运行）。**
- **实际结果**：**exit 0、stderr 0 字节、stdout 单行安全 report**；`ok:true`、`mode:'shadow'`、`readOnly:true`、**`rounds:1`、`reads:2`、`modelCalls:2`**；`toolCalls` 同时含 **`get_calendar_state` 与 `get_task_state`**（两域在同一轮均被真实模型调用并成功读取）；最终回答称日历为空、任务为 8 条 demo 种子（**仅事实记录，不评判模型质量**）。
- **临时目录 / 数据边界**：临时 store 下仅 `app.sqlite`（临时根目录另有 stdout.json/stderr.txt 记录文件）；probe 的 `STORE_DATA_DIR` 指向临时目录、未指向生产库（无法独立排除外部运行）。`TOMORROW_AUTHN_ENABLED=0` 为 **demo 单 owner / 种子口径**，**不代表 authn 多用户**；该次真实模型输出仅用于人工验收观察，非生产回复。

### 13.2 直接真实 `lib/llm.js complete` 最小调用（对象 `toolChoice`）

- **调用**：直接调用真实 `lib/llm.js` 的 `complete`（`.env.local` 配置，未打印密钥 / 模型 / 端点）；messages 为 system（只读规则）+ user；tools 为 `TURN_READ_TOOLS` 两工具；**`toolChoice` 精确对象 `{type:'function',function:{name:'get_task_state'}}`**；`temperature: 0`。
- **结果**：无 `ok:false` / 无 error code；`contentLength: 0`；**`toolCallNames: ['get_task_state']`**；**`mocked:false`**。
- **说明**：证明当前真实 provider（`.env.local` 配置）接受对象 `toolChoice` 并指定只读工具 `get_task_state`；未打印或记录密钥 / 模型名 / 端点；不据此推断所有 provider 均支持。

### 13.3 边界与不写成什么

- **单次手动抽样**：真实模型非确定；未保存原始日志入仓，仅记录结果摘要；**非 CI 回归、非自动化测试、非必测门槛**（CI 的本地 mock HTTP E2E 为 task-85，见 §12）。
- 真实模型是否支持对象 `toolChoice` 依赖具体 provider / 配置；若 provider 拒绝或调用失败，按既有 fail-closed 返回 `TURN_MODEL_FAILED`（安全失败、无 content）。
- **不得写成**：已通过生产 shadow / 已接生产聊天 / 已实现 A/B 对比 / 已上线 / 统计显著 / 已通过复审 / 已提交 / 真实 LLM E2E 已纳入 CI；本次记录不改变 6 失败码、工具面、两域强制先读契约、只读边界与计数（仍 **100/100、5300/623**）；仍只读、无写工具、不接生产聊天 / 路由 / UI / reply、不自动启动、不读写生产 DB、不返回用户路径；无 claimGuard。**task-87 已随 `04ea56de` 合入；当前工作树仅 docs task-93（Phase2C-3 真实模型验收补充记录）未提交、待复审；Phase2C-3 已随 `e2a2b294` 合入（待复审 / 验证）**。

### 13.4 Phase 2C-3 真实模型验收补充：`limit:50` 完整快照合规（2026-12-18 04:29 Asia/Shanghai 左右；Lead 手动、非 CI）

- **时间 / 性质**：约 **2026-12-18 04:29 Asia/Shanghai**（系统 12:29 PST / 20:29 UTC 左右）；**Lead 手动真实模型抽样、非 CI / 非自动化 / 非必测门槛**；原始日志未入仓、仅记录结果摘要；不写密钥 / 模型 / 端点 / 原始日志。本节为 **task-93 补充记录**（承接 §13.1–§13.3 的 Phase2C-2 手动验收，验证 Phase2C-3 `limit:50` 完整快照口径）。
- **命令 / 环境**：同 `node --env-file=.env.local scripts/turn-shadow-probe.mjs`；`STORE_DATA_DIR` 指向独立临时目录 `C:\todaycap\tmp\turn-shadow-live-p2c3-076776fb` 下 store（`STORE_BACKEND=sqlite`、`TOMORROW_AUTHN_ENABLED=0`、`TOMORROW_DEMO_SESSION=1`）；stdin `{"actor":"shadow-live-probe","text":"我明天有什么日程？任务里有哪些事？","history":[]}`。
- **实际结果**：**exit 0、stderr 0 字节、stdout report `ok:true` / `mode:'shadow'` / `readOnly:true`、`rounds:1`、`reads:2`、`modelCalls:2`**；`toolCalls` **精确为** `get_calendar_state` args `{"limit":50}` 与 `get_task_state` args `{"limit":50}`——**同轮两域均调用，且均为 Phase2C-3 完整快照覆盖（无有效 query + `limit:50`）**；`content` **352 字符**，回答称已读取最新快照、日历 0 条且无更多、任务 8 条均为已完成 demo 种子且无截止时间、只读未改动；临时 store 下仅 `app.sqlite`；**probe 的 `STORE_DATA_DIR` 指向临时目录、未指向生产库（无法独立排除外部运行）**。
- **边界 / 不写成什么**：**单次手动真实模型抽样，真实模型输出非确定；非 CI / 非自动化 / 非必测门槛；不能保证所有 provider / model 遵从本 prompt**。若模型只做局部 query / 小 limit，Phase2C-3 会按确定性契约强制补读，最终仍不满足完整覆盖则 `TURN_REQUIRED_READ_MISSING`；**本次真实模型合规是正向证据而非通用证明**。不得写成已通过生产 shadow / 已上线 / 已通过复审 / 已提交 / 统计显著 / 真实 LLM E2E 已纳入 CI；无 claimGuard；仍只读、无写工具、不接生产聊天 / 路由 / UI / reply、不自动读写生产 DB / 不返回用户路径。**状态**：HEAD **`e2a2b294`**（Phase2C-3 已合入；此前 `09e2525a` task-90 PARKED、`04ea56de` task-87、`994e8e04` task-85 等已合入）；**当前工作树仅 docs task-93（本补充记录）未提交、待复审**；counts 仍 **100/100、5300/623、loop310、additions 5/417、layer417** 不变；docs 待复审，不写成已提交 / 已通过 / 已上线。
## 14. Phase 2D 决策记录（PARKED）：受控生产 shadow hook —— 已评估、搁置、暂不实现（task-90，docs-only）

> **状态：已评估、搁置（PARKED）；暂不实现、未实现、未获批、未提交、不进入实现；本记录不是获批设计、不是待执行计划、不是已解决实现；不得写成已批准 / 已实现 / 已上线。** 完整内容见 [`PHASE2D-SHADOW-HOOK-DESIGN.md`](./PHASE2D-SHADOW-HOOK-DESIGN.md)。**当前 HEAD `e2a2b294`**；**当前工作树仅 docs task-93（真实模型验收补充，含本索引同步）staged、未提交**；**未改代码 / 测试 / manifest / layer-review**；**counts 仍 100/100（state8 + taskState13 + engine50 + probe29）、manifest 5300 / 623、additions 5 / 417、layer-review 417 entries、evidence state31/tools281/loop310/taskState69/shadow34 不变**。当前只读引擎 / 手动 CLI / 本地 mock E2E（§12）/ Lead 手动真实模型验收（§13，非 CI）交付物保持原状；**无生产 shadow hook**。
>
> - **准确现状**：`fiveLayers` 禁止新增 层差 ≥ 2 跨层边；`loop.js` / `shadow.js` / `tools.js` / `taskState.js` 当前 **L4**；`readModels/turnState.js` **L3**；`chat/reply.js` **L2**（已 import `lib/llm` L1 与多个 L3）；`application/chat.js` **L4**；app route **L5**；`lib/llm.js` **L1**。无 `TOMORROW_TURN_SHADOW` / `liveShadow` / 新 env / sink / 表；未改任何层 / 登记。
> - **已撤回候选草案（未定、不推荐、不作实施依据）**：旧方案 A（`loop/shadow` L4→L3 迁移、`reply.js` 内触发、共用生产 `lib/llm.complete`）**已撤回**；task-89 的“无迁移最小方案”候选及任何精确新增文件 / additions / layer-review 计数预期亦**撤回、未定**（不存在获批的精确计数；后续任何方案必须重新做层登记与架构 / 隐私复审，不能沿用候选或错误计数）。
> - **review-core 两次只读架构复审的阻断 / 待决清单（仍未解决）**：
>   1. **Provider 隔离**：不得共用生产 `lib/llm.complete` 的全局 breaker / usage / 诊断（shadow 失败可污染生产熔断；`[llm]` 诊断含 provider / 模型信息）；需独立 provider 隔离，**具体 isolation 入口 / 封装 / usage / budget 写点未定**；生产默认行为不得改变。
>   2. **Abort / 资源**：超时必须**真 abort**（AbortController + signal 透传实际请求）并**等待底层 settle** 才能释放并发 / 资源 / in-flight；不可只 resolve；超时安全 code、lib 内部 retry/fallback 成本与 `modelCalls` 口径、并发/熔断/计时器清理需兑现与测试。
>   3. **Hook 资格与边界**：不能放 `reply.js` / `generateReply`（quality 重写会重复、早于 turn 完成）；放 `application/chat.js` 还需覆盖 **planned / rule** 路径并**排除 eval / evidence / 直接 `beginChat` 脚本**（需显式 **production surface 资格标记**）；**detached / SSE / 取消 / 失败 / replay / noMemory / quality 中间**的 0/1 语义与 `after()` 归属（L5 route 经既有 L4 service；serverless 可丢弃）需钉死。
>   4. **Gate helper 落点与层登记**：gate helper 层 / 文件落点、新增文件数量与层登记均**未定**；不能把未经批准的错误计数当实施依据；后续须由 layer owner 重新评审并重做层登记 / archtest。
>   5. **隐私 / 成本 / 观测**：shadow 会把当前 actor **日程 / 任务 + `text` / `history` 再次发给 provider（二次外发）**，须隐私评审；`noMemory` / `replay` / `eval` / `quality 中间` 不得触发；仅元数据 sink 位置 / 谁读 / 保留期待定；**per-actor / 全局预算与共享存储**、token / usage 计量待定；reader `ensure` / migrate / seed 可能首次初始化写——**ensure 例外**（生产预初始化或只读副本 / 评审接受）待定，不绝对化“不写生产 DB”。
>   6. **旧方案撤回**：loop/shadow L4→L3 迁移、reply 内触发、共用 complete 等均已撤回，不推荐、不采纳。
> - **下一步**：需 **layer owner + product / privacy** 决策；在这些问题未解决前**不实施生产 shadow**；若未来重提，另立新任务 / 新提案重新做层登记与架构 / 安全 / 隐私评审并另行批准；当前保持只读引擎 / 手动 CLI / mock E2E / 手动真实模型验收原状。**非目标**：不实现任何 liveShadow / adapter / hook / gate / env / 预算 / sink；不改代码 / 测试 / manifest / layer；不改变用户回复 / SSE / DB；不做写入 / 自动 A/B / 跨用户共享。**PARKED：未实现 / 未获批 / 未提交 / 不进入实现。**

## 15. Phase 2C-3：完整快照覆盖（无有效 query + 生效 limit 50；task-91 实现 / task-92 文档；已随 `e2a2b294` 合入；待复审 / 验证；docs task-93 补充待复审 / 未提交）

> **状态与范围（现行）**：**Phase 2C-3 已随 `e2a2b294` 合入（`loop.js` / `turn-engine.test.mjs` / `turn-shadow-probe.test.mjs` / `layer-review.json` / `scripts/p5-manifest.json`）；当前 docs task-93 未提交、待复审；不写成已提交 / 已通过 / 已上线**。**HEAD `e2a2b294`**（task-90 Phase2D PARKED 已合入；task-87 `04ea56de` 已合入；task-85 `994e8e04` 已合入；Phase2C-2 `3d5a9420` 已合入；task-81 `0ed08911`、Phase2C-1 `0e80a2a2` 已合入，均待复审 / 验证）。**当前工作树仅 docs task-93（Phase2C-3 真实模型验收补充记录）未提交、待复审；Phase2C-3 已随 `e2a2b294` 合入（待复审 / 验证）**。**counts**：turn-engine **46→50（+4）**、turn-shadow-probe **28→29（+1）**、turn-state 8、turn-task-state 13 → 总定向 **95→100/100**；manifest **5295→5300（+5：engine +4、probe +1）/ files 623 不变**、patterns **629**、`p5TestFiles` **629** 不变；`loop.js` evidenceLine **290→310**（当前实测 392 行）；tools **355 / evidence 281**、shadow **62 / evidence 34**、taskState **92 / evidence 69** 不变；additions **5 文件 / size 417**、layer-review **417 entries** 不变；archtest **20/20** 实测；P5 全量 / build 待 Lead 实跑。**旧 Phase2C-2 口径（“任一成功读即覆盖 / 不限 limit”）为历史，由 Phase2C-3 取代**（§11 及旧测试描述中的 Phase2C-2 当时口径保留为历史；现行以本节为准）。**6 失败码、轮数 / 调用数上限、出站深拷贝、历史仅最近 12 条 user/assistant、nowMs 极值校验、最终回答严格无内容检测（仅非空字符串原样返回、无 claimGuard）全部不变；仍只读、仅两工具、无写。**
>
> **15.1 完整快照覆盖定义（唯一覆盖判据）**
>
> - **覆盖读 = 成功调用 + 无有效 query + 生效 `args.limit === 50`**：
>   - “无有效 query”：`query` 缺失、空串 `''`、或纯空白字符串（`trim()` 后为空）→ 视为无有效 query；任何非空有效 query（含 `limit:50`）**不算覆盖**。
>   - 生效 limit：`args.limit` 缺省为 20，或任何 `1..49`（以及其它非法由参数校验拒绝）**不算覆盖**；只有显式 `limit: 50`（工具最大值）算完整快照。
>   - `limit: 50` 且返回 `hasMore: true` **仍算覆盖**（已达可读上限 / 最大快照；不得据此猜缺失内容——prompt 规则 6 约束）。
>   - 只有成功且满足上述条件的调用才按工具名置 `scheduleRead` / `taskRead` 覆盖；**带 query / 较小 limit 的成功调用仍正常执行、计入 `reads`、审计 / 回填、可供模型回答时额外筛选或补充，但不置域覆盖**；重复读 / 别名 / query 不可绕过覆盖条件；写工具 / 未知工具 / 非法参数仍按原 allowlist 与失败码拒绝（`TURN_TOOL_NOT_ALLOWED` / `TURN_TOOL_ARGS_INVALID`）。
>
> **15.2 最终 gate 与失败**
>
> - **两域完整快照覆盖齐（`scheduleRead && taskRead`，按成功完整快照工具名记录）**才允许 `toolCalls: []` 的最终回答；缺任一域完整覆盖（包括只读一域完整快照、只做局部 query / 小 limit 读、重复读同一域、首轮直接答）→ **`TURN_REQUIRED_READ_MISSING`**（固定两域文案“模型未先读取当前日程和任务状态，已拒绝直接作答。”不变）；**无 content、无额外模型调用**。
> - 持续局部读 / 缺域时忽略强制补读反复要工具 → 触顶 **`TURN_MAX_TOOL_ROUNDS`**（超限批次不读、不再调模型、无 content）；两向对称（缺日程 / 缺任务）。
> - 模型忽略对象强制 `toolChoice` 直接 final → `TURN_REQUIRED_READ_MISSING`；任何失败分支不重试、不返回 content；失败码仍 **6 个**（`TURN_TOOL_NOT_ALLOWED` / `TURN_TOOL_ARGS_INVALID` / `TURN_READ_FAILED` / `TURN_MODEL_FAILED` / `TURN_REQUIRED_READ_MISSING` / `TURN_MAX_TOOL_ROUNDS`），无新增码、无 `TURN_WRITE_CLAIM_BLOCKED` / claimGuard。
>
> **15.3 `toolChoice` 每轮重算（`selectToolChoice`，`:292`）**
>
> | 条件（按完整快照覆盖计） | `toolChoice`（字符串或对象） |
> |---|---|
> | 首轮（尚未发生工具调用 / `firstCall`） | `'required'`（仍带 tools / temperature 0） |
> | 两域完整覆盖齐（`scheduleRead && taskRead`） | `'auto'`（允许额外只读 / 额外局部查询） |
> | 恰缺一域完整覆盖（另一域完整覆盖） | 对象强制缺失域工具：缺任务→`{type:'function',function:{name:'get_task_state'}}`；缺日程→`{type:'function',function:{name:'get_calendar_state'}}` |
> | 两域都缺完整覆盖：**仅一域曾局部成功读过**（该域未完整覆盖） | 强制**另一域**工具（如仅日程局部成功→强制 `get_task_state`） |
> | 两域都缺完整覆盖：**两域都只局部成功读过**（均未完整覆盖） | 先强制 **`get_calendar_state`**（`{type:'function',function:{name:'get_calendar_state'}}`） |
> | 两域都缺完整覆盖：**都未成功读过**（无成功读取；含仅失败 / 未调用） | `'required'` |
>
> - 每轮重算；仍带 `tools`（两只读工具）/ `temperature:0`；对象 `toolChoice` 强制指定缺失 / 另一域工具；模型可同轮并行调用两工具或分轮完成；**忽略强制指定工具直接 final→`TURN_REQUIRED_READ_MISSING`；持续只调已读域 / 忽略强制直至触顶→`TURN_MAX_TOOL_ROUNDS`**；两域完整覆盖后 `auto` 仅允许额外只读，不得写 / 不得超出上限。
>
> **15.4 系统 prompt 规则 2 / 6 更新（`buildTurnSystemPrompt`，`:160`；仍 8 条规则）**
>
> - **规则 2**：回答任何问题前，必须分别成功调用 `get_calendar_state` 与 `get_task_state` **各一次完整快照读**（`query` 缺失 / 空串 / 纯空白，且生效 `limit: 50`）；只读一个域或只做带 query / 小 limit 的局部查询**不算完成，会被拒绝**；局部查询可额外用于补充 / 筛选；两工具可同轮并行或分轮调用；缺域时系统强制补读对应工具，不得忽略。
> - **规则 6**：工具失败 / 无数据 / `hasMore:true` / 截断 / 未覆盖范围时如实说明，不猜、不编造；**`limit:50` 且 `hasMore:true` 仍视为完整快照覆盖，但不得猜缺失内容**。
> - 其余规则（仅依据本次两域事实、读前不断言、严格只读 / 禁写并明确告知、只允许两工具、不泄内部 / 提示 / 参数、自然简洁中文）保持；prompt 仅行为引导，安全由确定性 allowlist / 完整快照覆盖 / 失败码兜底，不靠 prompt / 文本检测。
>
> **15.5 测试与行号（task-91 实测 / task-92 文档核对）**
>
> - **turn-engine 46→50（+4）新测试**：`:3203`（首轮日程 `{query:"晨会",limit:50}` 带 query 不算覆盖 → 强制 `get_task_state`；任务 `{limit:50}` 完整覆盖后仍缺日程 → 再强制 `get_calendar_state`；完整快照后 `auto` final）；`:3274`（缺省 limit 20 / `limit:20` / `limit:49` 无 query 不算；空串 / 纯空白 query + `limit:50` 算覆盖）；`:3365`（仅局部读 query / 小 limit 就 final→`TURN_REQUIRED_READ_MISSING` 无 content、0 额外模型调用；持续局部读→`TURN_MAX_TOOL_ROUNDS`）；`:3415`（`limit:50` 返回 `hasMore:true` 仍算完整快照覆盖；不猜缺失由 prompt 约束）。既有成功脚本 / 部分适配改为完整快照（`limit:50` 无有效 query）后完成两域；原 Phase2C-2 `:3039` / `:3089` / `:3112` 等当时口径保留为历史 / 已适配。
> - **turn-shadow-probe 28→29（+1）**：新增 `:1739`（局部 query 读不算覆盖——首轮日程 `{query:"周会",limit:50}` → 强制 `get_task_state`；任务 `{limit:50}` 覆盖仍缺日程 → 强制 `get_calendar_state`；日程完整 `{limit:50}` 后才 `auto` final）；`:1323` 局部 `limit:20` 日程读后忽略强制补读任务直接 final → `TURN_REQUIRED_READ_MISSING`；`:1496` / `:1652` 等本地 mock E2E 成功脚本适配为完整快照（`limit:50` 无有效 query）；report 形状 / 无泄漏边界不变。
> - **其它测试不变**：turn-state 8（真实临时 SQLite）、turn-task-state 13、archtest 20/20；loop/tools 与 probe 常规单元测试全 fake；E2E 本地 mock provider 仅 `127.0.0.1`；真实外部 provider 仍仅手动 / 隔离，非 CI。**同步登记**：`layer-review.json` loop 条目 responsibility 更新为 Phase2C-3 / evidenceLine 310；`scripts/p5-manifest.json` cases 5300（+5：engine +4、probe +1）；仅 `turn-engine.test.mjs` / `turn-shadow-probe.test.mjs` hash 变化，loop 源码 hash 不在 p5 manifest；additions / layer-review entries 数量不变（5 / 417）。
>
> **15.6 历史口径与状态**
>
> - **历史 Phase2C-2（已被取代）**：Phase2C-2 当时“任何成功调用（任一工具 / 任意 limit / 带 query 亦可）成功读一次即置域覆盖；两域各成功一次即可 final；对象 `toolChoice` 仅按 `scheduleRead/taskRead` 是否已成功”为**历史口径**，由 Phase2C-3 完整快照覆盖取代；Phase2C-2 历史计数（93/95/26/28/46/290 等）保留在 §11 / §12 / §13 / §14 与 changelog 中。Phase2C-3 当前 **100/100、5300/623、engine50、probe29、loop310**；旧值 95/5295/probe28/engine46/loop290 作为历史保留。
> - **状态**：task-91 Phase2C-3 实现（`loop.js` / 两个测试 / `layer-review.json` / `p5-manifest.json`）已随 **`e2a2b294` 合入（待复审 / 验证）**；docs task-92 已记录；**当前工作树仅 docs task-93（真实模型验收补充记录）未提交、待复审**；**不写成已提交 / 已通过 / 已上线**；P5 全量 / build 待 Lead 实跑；仍只读、无写工具、不接生产 / 不自动启动、无 claimGuard。