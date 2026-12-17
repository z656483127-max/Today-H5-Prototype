# Phase 2D 决策记录：受控生产 shadow hook —— 已评估、搁置（PARKED）

> **状态：已评估、搁置（PARKED）；暂不实现、未实现、未获批、未提交、不进入实现。本文件是决策 / 复审记录，不是获批设计、不是待执行计划、不是已解决实现；不得写成已批准 / 已实现 / 已上线。**
>
> **当前基线（未改变）**：HEAD **`e2a2b294`**（task-87 手动真实模型验收记录已合入；task-85 已随 `994e8e04` 合入；Phase2C-2 `3d5a9420` 已合入）；**当前工作树仅 docs task-93（Phase2C-3 真实模型验收补充记录）未提交、待复审；Phase2C-3 已随 `e2a2b294` 合入（待复审 / 验证）；本 PARKED 记录保持 PARKED（task-90 已随 `09e2525a` 合入）；本 PARKED 记录未改层 / 未实施；Phase2C-3 已随 `e2a2b294` 合入（见 PHASE2A §15）；**counts 仍：定向 100/100（state8 + taskState13 + engine50 + probe29）、manifest 5300 / 623、files 623、patterns 629、additions 5 文件 / size 417、layer-review 417 entries、evidence state31 / tools281 / loop310 / taskState69 / shadow34**。当前只读引擎 / 手动 CLI / 本地 mock E2E / Lead 手动真实模型验收交付物保持原状。
>
> 相关：[`PHASE2A-READONLY-TURN-ENGINE.md`](./PHASE2A-READONLY-TURN-ENGINE.md)（§14 PARKED 索引、§15 Phase2C-3 现行；§9 手动探针、§11 Phase2C-2、§12 本地 mock E2E、§13 手动真实模型验收）、[`README.md`](./README.md)、[`PHASE0-ACCEPTANCE.md`](./PHASE0-ACCEPTANCE.md)。

## 1. 决策摘要

- **结论：Phase 2D（受控生产 shadow hook）已评估，决定搁置（PARKED），暂不实现。** 当前没有获批的层方案、provider 隔离方案、触发方案或精确的层登记数字；先不做生产 shadow 接入。
- **依据**：review-core 两次只读架构复审（见 §3）提出多项阻断 / 待决，涉及 provider 隔离、Abort / 资源、hook 资格与触发边界、gate helper 落点与层登记、隐私二次外发与预算 / 存储 / ensure 例外等；在这些问题解决前不具备实施条件。
- **本文件不是获批设计或待执行计划**；旧候选草案（task-88 与 task-89 修订）均已撤回 / 未定，不推荐、不作为实施依据（见 §2）。若未来重新考虑，必须立新任务重新做层登记、架构 / 安全 / 隐私评审并另行批准。
- **当前状态**：不进入实现；本 PARKED 决策不修改任何配置、env、代码、测试、manifest、layer；不启用任何生产开关。当前 HEAD `e2a2b294`；all counts 为 100/100、5300/623、additions 5/417、layer-review 417（Phase2C-3 已随 `e2a2b294` 合入（loop.js / 两测试 / layer-review / manifest；见 PHASE2A §15））。

## 2. 准确现状（与是否实施提案无关的既成事实）

| 项目 | 当前事实 |
|---|---|
| 层门禁 | `fiveLayers` / archtest 禁止新增 层差 ≥ 2 的跨层边；`layer-review` / `additions` 为硬登记，不得绕过 / 关闭 / 伪造 |
| 只读 Turn Engine 相关 | `turnEngine/tools.js`、`loop.js`、`shadow.js`、`taskState.js` 当前均为 **L4** |
| 只读读取模型 | `readModels/turnState.js` 当前 **L3** |
| 聊天回复 | `chat/reply.js` 当前 **L2**，**已 import `lib/llm.js` L1** 与多个 L3；`application/chat.js` 当前 **L4** |
| 路由 | app route 当前 **L5**，不直接依赖 L1 |
| 模型客户端 | `lib/llm.js` 当前 **L1**（含生产 `complete` / `streamText`、全局 breaker / usage / `[llm]` 诊断） |
| 生产 shadow hook | **不存在 / 未接入**：无 `TOMORROW_TURN_SHADOW`、无 `liveShadow`、无生产 reply 旁路、无新增 env / 表 / sink |
| 现有交付物 | 只读 Turn Engine（两域强制先读 / 对象 `toolChoice`）、手动 shadow CLI 探针、本地 mock HTTP E2E（task-85）、Lead 手动真实模型验收（task-87，非 CI）保持原状；均非生产 shadow hook |
| 计数 / 登记 | counts 100/100、manifest 5300/623、files 623、patterns 629、additions 5 / size 417、layer-review 417 entries、evidence 不变 |

## 3. review-core 两次只读架构复审的阻断 / 待决清单

以下为复审提出的问题与未决项，**仍未解决**（不得写成已解决 / 已实现）：

1. **Provider 隔离（阻断）**：曾拟共用生产 `lib/llm.complete` 的**全局 breaker / usage / 诊断**不可行——shadow 失败可污染生产熔断 / 状态，`[llm]` 诊断可能含 provider / 模型 / 请求信息。需**独立 provider 隔离**（独立 breaker / 计数 / usage / 诊断策略）；具体 isolation 入口 / 封装位置、usage / budget 记到哪里 / 是否新增写点**均未定**。生产默认行为不得改变；shadow 不得触发生产 usage / billing。
2. **Abort / 资源**：超时必须**真实 abort**（AbortController + signal 透传到实际请求）并**等待底层 promise settle** 后才能释放并发 / 资源 / in-flight 槽位；**不可只 resolve 就提前释放**。超时安全 code、lib 内部 retry / fallback 成本与 `modelCalls` 口径、并发 / 熔断 / 定时器清理都需兑现与测试。
3. **Hook 资格与边界**：**不能放在 `reply.js` / `generateReply`**——quality 重写会重复影子 / 早于 turn 完成 / 与中间态混淆；放 `application/chat.js` 仍需覆盖 **planned / rule** 路径并**排除 eval / evidence / 直接 `beginChat` 脚本**（需显式 **production surface 资格标记**）；**detached / SSE / 取消 / 失败 / replay / noMemory / quality 中间**的 0/1 触发语义与 `after()` 归属（L5 route 经既有 L4 service？serverless 可丢弃？）**需钉死**。当前未实现、未测试。
4. **Gate helper 落点与层登记**：gate helper 放哪一层 / 哪个文件、与触发边界 / provider adapter 的 import 关系、新增文件数量与层登记（以及任何 additions / layer-review 数字）**均未定**；不能把未经批准的错误计数当实施依据。任何后续方案必须由 layer owner 重新评审并重做层登记 / archtest。
5. **隐私 / 成本 / 观测**：shadow 会把**当前 actor 的日程 / 任务 + `text` / `history` 再次发送给真实 provider（二次外发）**，须隐私评审覆盖；`noMemory` / `replay` / `eval` / `quality 重写中间` 不得触发；日志仅元数据（sink 位置 / 谁读 / 保留期待定）；**per-actor / 全局预算与共享存储**、token / usage 计量待定；reader `ensure` / migrate / seed 可能首次初始化写——**ensure 例外**（生产预初始化或只读副本 / 评审接受）待定；不绝对化“不写生产 DB”。
6. **旧方案已撤回**：此前候选（loop / shadow **L4→L3 迁移**、**reply 内触发**、**共用 `lib/llm.complete`**；以及后来的“无迁移最小方案”候选与任何精确的新增 / 层登记数字）均已**撤回 / 未定**，不推荐、不采纳、不作为待执行计划。只读复审只说明风险与未决项，不代表任何方案获批。

## 4. 已撤回的候选草案（仅历史备注，未定、不推荐）

- **task-88 候选**：曾拟 `loop.js` / `shadow.js` L4→L3、`reply.js` 内触发、把生产 `lib/llm.complete` 传入；**已撤回**（违反层 / 触发 / provider 隔离要求）。
- **task-89 候选修订**：曾拟“无迁移最小方案”（loop/shadow/tools/taskState 留 L4、新增 L3 `liveShadow` 编排、application/chat hook、L2 adapter、独立 provider 等）及若干精确的层 / 计数预期；**已撤回 / 未定**——因触发资格（planned / rule / eval / evidence / beginChat）、gate helper 落点、隔离入口、Abort 资源、隐私预算 / ensure 等阻断 / 待决未解决，且**不存在获批的精确新增文件 / additions / layer-review 数字**。
- **结论**：以上均只作历史评审记录保留；不得作为实施依据、不得写成“推荐方案 / 已批准 / 拟实施”。本文不给出新的层迁移方案或新计数。

## 5. 待决策 / 下一步

- 需 **layer owner + product / privacy** 决策：是否以及如何做 provider 隔离、Abort / 资源、production surface 资格标记与 hook 边界、gate helper 落点、隐私二次外发 / 预算 / 存储 / ensure 例外；**在这些问题未解决前不实施生产 shadow**。
- 若未来重提：另立新任务 / 新提案，重新做层登记与架构 / 安全 / 隐私评审，并单独批准；不能沿用已撤回候选或任何未批准计数。
- **当前保持现状**：只读引擎、手动 CLI、本地 mock E2E、Lead 手动真实模型验收（均非生产 shadow）不变；本次仅记录“已评估、搁置”决策与阻断清单。

## 6. 非目标（本次明确不做）

- 不实现任何 `liveShadow` / provider adapter / hook / gate / env / 预算 / sink；不改代码、测试、manifest、layer-review；不新增或修改任何计数 / 登记；不提交。
- 不声称已批准、已实现、已解决 BLOCKED、已上线；不把本决策记录写成待执行计划。
- 不改变用户回复 / 聊天 / SSE / DB / 权限 / 日志；不新增生产依赖；不做写入、自动 A/B 展示、跨用户共享或内容留存。

## 7. 状态 / 追溯

- **task-90 决策记录（supersedes task-88 / task-89 候选草案）**：Phase 2D = **已评估、搁置（PARKED）、暂不实现、未批准、未提交**；docs-only；当前 HEAD **`e2a2b294`**、counts 100/100、manifest 5300/623、additions 5/417、layer-review 417 不变；Phase2C-3 已随 `e2a2b294` 合入；当前工作树仅 docs task-93（真实模型验收补充记录）未提交、待复审；本 PARKED 记录保持 PARKED。
- PARKED 决策不变；现行只读契约以 PHASE2A §15（Phase2C-3 完整快照覆盖）为准，此前 §9 / §11 / §12 / §13 为历史 / 增补记录。
