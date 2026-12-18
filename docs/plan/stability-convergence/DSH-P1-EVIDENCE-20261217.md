# DSH P1 证据包：只读 Turn Engine / shadow 边界 / Phase2D PARKED / 切换回滚

> 交付方：DSH。审阅方：GPT / operator。
> 分支：`phase0-1-stability`，落盘时 HEAD `c678038a`（本包提交后以新 HEAD 为准）。
> `origin/master = 873770db`。**未合 master、未部署、未接生产聊天。**
> 相关旧文档：`PHASE2A-READONLY-TURN-ENGINE.md`、`PHASE2D-SHADOW-HOOK-DESIGN.md`。旧文档中的阶段/计数为历史时点；本包按当前代码与实测口径整理，P0 证据另见 `DSH-P0-EVIDENCE-20261217.md`。

## 0. 结论先说

- Phase 2A–2C 的**只读 Turn Engine 已实现并通过定向测试**：只读当前 actor 的日程 + 任务，两域各成功读取至少一次后才允许 final；无写工具、无写函数、无 claimGuard、无内容检测。
- **仍未接生产**：生产 chat/reply/route/UI 不引用 turnEngine、shadow、探针；没有生产 shadow hook、没有 `TOMORROW_TURN_SHADOW` / `liveShadow`、没有生产 A/B。
- **shadow 是离线薄入口 + 手动 CLI 探针**，不是生产旁路；`shadow` 返回 `mode:'shadow', readOnly:true`。
- **Phase 2D 保持 PARKED**：未批准、未实现、未提交；不是待执行计划。解除需重新立任务并解决 provider 隔离、Abort/资源、hook 资格/触发边界、gate/层登记、隐私/预算/ensure 五类问题，另行评审批准。
- **现在没有“新旧路径切换开关/回滚脚本”可执行**（因为没有接生产）。当前生产仍只走旧路径；下面是将来若接 shadow 的切换前置条件与回滚边界，不是批准方案。

## 1. Phase 2A–2C 实际能力与尚未接入的范围

### 已实现（源码 + 测试）

| 文件 | 层 | 作用 |
|---|---|---|
| `server/tomorrow/readModels/turnState.js` | L3 | `readTurnScheduleState`：真实 eventStore 新鲜读当前 actor 活跃日程；白名单投影；无缓存/无写 |
| `server/tomorrow/turnEngine/taskState.js` | L4 | `readTurnTaskState`：经真实 `application/tasks.listTasks(actor, limit+1)` 每次新鲜读当前 actor 全部任务（含 pending/done/cancelled，最新在前）；10 键白名单（id/title/status/disposition/dueAt/completedAt/updatedAt/createdAt/projectId/version）；脏 id→null；无缓存/已初始化后零写 |
| `server/tomorrow/turnEngine/tools.js` | L4 | 只读 allowlist：`get_calendar_state`、`get_task_state`；同 schema（query≤80、limit 1..50 默认20、additionalProperties:false）；写/未知工具 `TURN_TOOL_NOT_ALLOWED` 且 0 读取；两 reader 必填；零写函数 |
| `server/tomorrow/turnEngine/loop.js` | L4 | 原生 tool-call 循环：两域强制先读 `scheduleRead && taskRead`；每轮重算 `toolChoice`；两域齐才 `auto` final；6 个固定失败码；轮数/调用数/历史有界；无 claimGuard、无内容检测 |
| `server/tomorrow/turnEngine/shadow.js` | L4 | 只 import loop 的 shadow 薄入口；`validateReadOnlyTurnInput` 后转调 `runReadOnlyTurn`；返回 `mode:'shadow', readOnly:true`；不接生产 |
| `scripts/turn-shadow-probe.mjs` | 脚本（不进层图） | 手动只读 shadow CLI：人工 stdin、显式环境门禁 `DEEPSEEK_API_KEY`(sk-)+`REAL_MODEL_ENABLED=1`；否则固定拒绝；输出安全 report；非生产、非自动启动、非 A/B |

关键契约：

- **两域强制先读**：任何 final 前日程、任务两域各成功读取至少一次。首轮 `toolChoice='required'`；缺任务→对象 `{type:'function',function:{name:'get_task_state'}}`；缺日程→对象 `{type:'function',function:{name:'get_calendar_state'}}`；两域齐→`'auto'`；只读一域就 final→`TURN_REQUIRED_READ_MISSING`；模型忽略对象 toolChoice 直接 final→同样拒绝，持续只调已读域→`TURN_MAX_TOOL_ROUNDS`。
- **6 个失败码**：`TURN_TOOL_NOT_ALLOWED`、`TURN_TOOL_ARGS_INVALID`、`TURN_READ_FAILED`、`TURN_MODEL_FAILED`、`TURN_REQUIRED_READ_MISSING`、`TURN_MAX_TOOL_ROUNDS`。无 `TURN_WRITE_CLAIM_BLOCKED`。
- Phase 2C-3 完整快照覆盖口径：`get_calendar_state` / `get_task_state` 的成功读取必须**无有效 query 且生效 limit=50** 才算覆盖；局部 query 或小 limit 虽可执行并计 reads，但不算完整覆盖；缺域仍强制补读。`hasMore` 来自 `limit+1` 探测。
- 最终回答只校验“非空字符串”并原样返回；**没有任何内容检测 / claimGuard**（已评估后撤回）；不得把 prompt 当安全边界。

明确**未接入 / 未做**：

- 未接生产聊天/路由/UI/`chat/reply`；未接 `lib/tools` runner；没有生产旁路、没有新 HTTP 路由。
- 不写任何业务数据：无 create/update/delete/提醒/任务写/记忆写工具；不调 kernel/ledger/通知。任务域仅只读列表。
- 不读/写生产 DB；探针只对临时隔离 `STORE_DATA_DIR`（或已初始化隔离副本）运行。读取的日程/任务只回填给模型，不打印、不落盘；report 不含 events/tasks/actor/text/密钥/路径。
- 不含记忆、提醒投递、流式输出、多用户其他域、多轮会话状态持久化、真实聊天。
- 不含生产 shadow hook 的设计批准；Phase2D 未实施。
- 非测试/非 `turnEngine` 代码对 `turnEngine/shadow`、`runReadOnlyTurn`、探针的引用检查：仅 `scripts/p5-manifest.json` 的测试登记（本轮 grep 复核）；生产 chat/application/routes 无引用。

### 本轮复跑结果

在 `c678038a`（P0 证据包提交）上重跑：

```powershell
node --test server/tomorrow/turn-state.test.mjs server/tomorrow/turn-task-state.test.mjs server/tomorrow/turn-engine.test.mjs server/tomorrow/turn-shadow-probe.test.mjs
```

结果：**tests 100 / pass 100 / fail 0 / skipped 0**（约 2.8 秒）：

- `turn-state.test.mjs`：8
- `turn-task-state.test.mjs`：13
- `turn-engine.test.mjs`：50
- `turn-shadow-probe.test.mjs`：29（其中 2 条为本地 127.0.0.1 mock HTTP E2E：spawn 真实 CLI + 真实 `lib/llm.complete` + 两真实 reader + 临时 STORE；不是外部 provider）

当前全量 P5 于 `c678038a` 提交 hook：**5323 cases / 5322 pass / 0 fail / 1 skip**；manifest 626 files / 5323 cases / 632 patterns；archtest 20/20。以上定向 100/100 的旧计数仍成立；总 P5 的新增来自 P0 证据/冷启动/迁移/批量测试。

## 2. Shadow 执行“零业务副作用”的证据（边界要准确）

### 确定性只读边界（不靠 prompt）

- 工具 allowlist 只有两个只读工具；写/未知工具被拒且 0 读取；无写工具、无写函数、无 kernel/ledger/通知调用。
- 两 reader 分别只调用 `eventStore.listScheduleEvents` 与 `application/tasks.listTasks` 的新鲜只读路径；任务 10 键/日程白名单投影；不返回 owner/内部/凭据字段。
- 静态测试：`turn-task-state.test.mjs` 源码断言 `taskState.js` 唯一 import 为 `listTasks`、无 fs/DB/network/SQL/eval/写函数等；`turn-state.test.mjs` 真实临时 SQLite 验证读隔离/零写；`turn-engine.test.mjs` 验证 allowlist/校验/失败码/无写路径/两域强制先读。
- loop/tools/shadow 的所有依赖由调用方注入，模型 args 不能覆盖 actor/nowMs/reader；最终回答在缺域时直接拒绝且无 content。

### “零业务副作用”不是“任何磁盘一个字节都不写”

- reader 在首次访问临时 SQLite 时可能有 store 既有 ensure/migrate/seed 初始化（ensure 例外）；这是初始化，不是业务写入。探针只允许临时隔离 STORE_DATA_DIR，不指向生产。
- 证据：
  - `turn-state.test.mjs` / `turn-task-state.test.mjs` 的真实临时 SQLite 用例验证已初始化后读取**零写**、跨 owner 隔离、软删过滤、返回不共享可变引用；
  - 本地 mock HTTP E2E（probe 内 2 条）实际走真实 CLI → 真实 `lib/llm.complete` → 真实两 reader → 临时 STORE，只产生既有 `app.sqlite`，report/stdout/stderr 无 actor/text/key/任务标题/events/tasks/路径泄漏；忽略对象 toolChoice 时 `TURN_REQUIRED_READ_MISSING`、无 content/无额外模型调用；
  - 真实生产路径无调用入口：生产 chat/route 未 import turnEngine/shadow/探针；不存在 shadow hook/flag/sink；所以当前生产行为不因这些代码改变。

### 真实模型验收（仅手动、非 CI、非系统化）

- Phase2C-2 有一次手动隔离临时 store 的真实模型探针：`toolChoice='required'`，两工具同轮，ok:true、reads=2、modelCalls=2、rounds=1。
- 另有一次直接 `lib/llm.complete` 的最小对象 toolChoice 调用返回 `get_task_state`；以及 Phase2C-3 后手动再跑：`toolCalls=[get_calendar_state {"limit":50}, get_task_state {"limit":50}]`、reads=2、modelCalls=2、rounds=1、ok:true，stderr 0、content 352 字符，临时 store 仅 app.sqlite；没有生产库/生产流量。
- **限制：单次手动抽样、非确定、非 CI、非必测门槛、不保证所有 provider/model 遵从 prompt；不能把文档计数/单次成功当成“系统化真实模型评测已通过”。** 系统性真实模型评测目前未做，需另立计划/预算。

## 3. Phase 2D PARKED 原因与解除条件（不是待执行计划）

状态：**已评估、搁置（PARKED）、未批准、未实现、未提交**。当前无生产 shadow hook、无 `TOMORROW_TURN_SHADOW`/`liveShadow`、无新 env/表/sink。旧候选草案（task-88/89）已撤回，不作为实施依据。

阻断/待决（原样，未解决）：

1. **Provider 隔离（阻断）**：不能共用生产 `lib/llm.complete` 的全局 breaker/usage/诊断——shadow 失败可能污染生产熔断/状态；`[llm]` 诊断可能含 provider/模型/请求信息。需独立 breaker/计数/usage/诊断策略；隔离入口/预算/写点均未定。生产默认行为不得改，shadow 不得触发生产 usage/billing。
2. **Abort/资源**：超时须真实 abort（AbortController + signal 透传到请求）并等底层 promise settle 后再释放并发/资源/in-flight；不能只 resolve 就提前释放。lib 内部 retry/fallback 成本、`modelCalls` 口径、并发/熔断/定时器清理需兑现与测试。
3. **Hook 资格/触发边界**：不能放 `reply.js`/generateReply（quality 重写会重复影子/早于 turn 完成/与中间态混淆）；即使放 application/chat 仍需覆盖 planned/rule 并排除 eval/evidence/直接 beginChat 脚本，需显式 production surface 资格标记；detached/SSE/取消/失败/replay/noMemory/quality 中间的 0/1 触发与 after() 归属需钉死。当前未实现/未测试。
4. **Gate helper 落点与层登记**：放哪一层/文件、与触发边界/provider adapter 的 import 关系、新增文件与层登记、additions/layer-review 数字均未定；必须 layer owner 重新评审并重做 archtest。
5. **隐私/成本/观测**：shadow 会把当前 actor 的日程/任务+text/history 再次发给真实 provider（二次外发），需隐私评审；noMemory/replay/eval/quality 中间不得触发；日志只元数据，sink 位置/读者/保留期待定；per-actor/全局预算与存储、token/usage 计量待定；reader ensure/migrate/seed 首次可能写——ensure 例外待定，不能绝对化“不写生产 DB”。

解除/重提条件：

- 需 layer owner + product/privacy 对上述五类问题作决定；**先解决 provider 隔离、Abort/资源、production surface 资格/hook 边界、gate/层登记、隐私/预算/ensure 例外**。
- 若未来重提：另立新任务、新提案，重新做层登记与架构/安全/隐私评审并单独批准；不能沿用撤回候选或未批准计数。
- 在满足前：不实现、不启用任何生产开关、不动用户回复/聊天/SSE/DB/权限/日志。当前只读引擎、手动 CLI、本地 mock E2E 保持原状。

## 4. 新旧执行路径切换与回滚方案（现状/门槛）

### 现在的事实

- 生产只有旧路径；旧路径未改。新只读 Turn Engine 没有任何生产 call site（无 chat/reply/route/UI 接线）。
- 没有可执行的新旧切换开关或回滚脚本：`TOMORROW_TURN_SHADOW` 不存在，`liveShadow` 不存在；探针手动运行、显式环境门禁，不是生产切换。
- 因此当前“回滚”不需要动作；不部署即保持旧路径。

### 将来若 operator 另行批准受控 shadow 接入（不是当前已批方案）

切换前置（来自 PARKED 阻断清单，未定项须新评审）：

1. 独立 provider/breaker/usage/诊断，shadow 失败不污染生产；
2. 真实 Abort + settle + 资源/计时器清理；有界超时/成本；
3. 显式 production surface 资格/触发边界（排除 eval/evidence/直接 beginChat/noMemory/replay/quality 重写中间等）；0/1 触发语义明确；
4. gate helper 落点/层登记重新评审通过；archtest；
5. 隐私（二次外发）/预算/sink/ensure 例外获批。

建议的切换/回滚门槛（**设计建议，非批准方案**）：

- 默认关闭的新入口，先 shadow-only（不改用户回复、不写业务）；小流量/白名单/预算封顶；shadow 输出只用于离线审计，不展示、不当作已生效动作。
- 观测通过后若再谈“启用”，须另行批准并验证质量/成本/安全；本次未提议直接替换生产回答路径。
- 回滚应保持旧路径 untouched：关闭新入口/开关即回到旧路径；不改旧 schema/旧 API 契约；如需 down 只按迁移回退脚本单独演练（见 P0 证据包第 7 节）。
- 当前没有这些开关/脚本，以上仅作为未来提案必须满足的门槛，**不是已实现能力**。

## 5. 给 GPT 的 P1 清单逐项回答

| GPT P1 问题 | 回答/证据 |
|---|---|
| Phase2A–2C 实际能力与尚未接入范围 | 本文 §1；四测试文件定向 **100/100** 实跑；生产引用检查无 turnEngine/shadow/probe call site |
| 影子执行零业务副作用证据 | 本文 §2：allowlist/无写函数、两 reader 只读/已初始化零写、静态测试、真实临时 SQLite、本地 mock E2E 只初始化既有 app.sqlite、无 report 泄漏；不声称为“绝对零磁盘写”（ensure 例外） |
| Phase2D PARKED 原因与解除条件 | 本文 §3 + `PHASE2D-SHADOW-HOOK-DESIGN.md`：五类未决；需重新立任务与新评审，不是待执行计划 |
| 最新真实模型评测结果 | 本文 §2 末尾：只有手动单次（Phase2C-2 / Phase2C-3），非 CI、非系统化；系统性评测未做、未宣称通过 |
| 新旧执行路径切换与回滚方案 | 本文 §4：当前无切换/开关/回滚脚本、旧路径未改；未来前置与门槛未定，属于未来新提案；当前不接生产 |

## 6. 明确未验证 / 未做

- 未在生产或真实聊天上运行 Turn Engine/shadow；无生产 A/B、无生产 shadow hook。
- 未做系统化真实模型评测；手动样本非确定、非门槛。
- 未做 provider 隔离实现、Abort/资源、hook/gate/层登记、隐私预算、生产 sink。
- 未改旧路径，未部署，未合 master。
- 本轮 P1 只读文档与 Phase2 定向测试复跑；P0 证据见 `DSH-P0-EVIDENCE-20261217.md`。
