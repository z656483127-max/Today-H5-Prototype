# 第六轮 P2 · R4（P1-E 残余）评估笔记（2026-12-15）

范围：只读评估 + 真机数据核对；**未改代码**（R4 为 P2，不阻断内测；不在本轮做 R5）。产出：本笔记 + `r6-new-account-smoke.json` 中 `coldStart.judgments` / `cold.chat_doc.*` 的实测佐证。
依据文件：`server/tomorrow/judgmentLog.js`、`server/tomorrow/application/judgments.js`、`app/api/tomorrow/judgments/route.js`、`server/tomorrow/chat/reply.js`、`server/tomorrow/chat/context.js`、`server/tomorrow/intentRouter.js`、`server/tomorrow/quality/precheck.js`、`app/api/chat/route.js`。

## 1. 结论摘要

1. **claim=0 是“未触发”，不是捕获坏了**：本次最终 smoke 的 A 账号 `judgments` 30 条（`memory 9 / task 5 / event 3 / artifact 5 / claim 0 / route 8`），新账号冷启动全程所有写动作都有真实落库（规则任务/模型 task_create/事件/例程/记住/陈述），未出现「没落库却声称完成」，所以 `chat.claim` 一个都没发；`chat.guard` 也未命中。P1-E 捕获链路本身有单测覆盖（`judgment-capture.test.mjs` 等），本轮未新增 claim 真机证据（见 §2 安全触发方案，未执行）。
2. **artifact 读口 `counts` 混源/重复计数（真实存在，非阻断）**：R3 之后聊天 `generate_document` 产物既进 `work-artifacts.json`（R3 登记），又经 `reply.js` 的 `onToolArtifact → captureChatJudgmentEvent('artifact.generated')` 进 `judgments.json`（source=`chat.artifact`）；`collectJudgments` 两处都各 push 一次 → 同一 hash 两条 artifact、`counts.artifact` 重复。实测 A：`work-artifacts` 3 条（1 面板 + 2 聊天文档）+ judgment log artifact 2 条（2/2 与 work-artifacts 重叠）= `counts.artifact=5`，实际 distinct 3。给出最小去重位置/补丁思路（§3，未改）。
3. **`routeId` 在生产实际是“按 target 派生”的常量**：`chat/context.js:391` 只传 `workMeta`，**没传 `routeMeta`**；`reply.js:844` `normalizeRouteMeta(null)` → conversationId/turnId 为 null、hop=0 → `routeIdOf` 的 seed 只剩 target → 同一 target 跨轮/跨账号同号（例：`tasks.create` 恒为 `rt-i4o3md`，`events.create` 等亦然）。它不是回执唯一键/安全凭据；当前 capture 去重靠 `turnId`（`judgmentWork.turnId`）所以生产不误伤；但任何用 routeId 做“本轮唯一”的假设都不成立（§4）。
4. **500 条上限是“全 kind 共享、按 actor、全局入队顺序淘汰最旧”**（`JUDGMENT_MAX_PER_ACTOR=500`）；route 类是高频 kind（每轮非 chat 都一条），可能把 claim/artifact 等挤出去；`counts` 是“已收集全量”的计数（在 kind 过滤/分页之前），不等于当前页条数（§5）。
5. **跨进程/重启同 turn 去重无持久保证**：去重 `captureSeen` 是进程内 `Map`（上限 4096，FIFO 淘汰）；`recordJudgment` 落盘不按 key 判重。重启/多实例/Map 淘汰后，同一 `turnId` 事件重放会重复写；跨轮若缺失 turnId 回退 routeId 又会因 routeId 常量而误去重（§6）。
6. `TOMORROW_QUALITY_V1=1` 的重写**不是** claim 的可靠制造器：claim 捕获发生在 `generateReply` 的 `emit` 包装（`reply.js:1235-1243`，在 precheck 之前），precheck 重写只改最终发送文本/质量结果；要制造 claim 必须让 guard 真的命中（§2）。

## 2. 真机 claim=0 现状、claim/guard 捕获点、安全触发方案

### 2.1 捕获点（代码事实）

| 事件 | 发出位置（reply.js） | 归一化/落盘 | 触发条件 |
|---|---|---|---|
| `intent.route` / `route.failed` | `1253-1255` / `1252` | `routeCapture`（judgmentLog.js:153-192），source=`chat.route` | 非 chat 意图或 ask / 路由失败 |
| `chat.claim`（任务假回执最终防线） | `1334-1341`：task 意图 + 无成功 `task_create`/确定性任务成果 + `taskUnbackedClaim(finalText)` → 追加 `TASK_UNBACKED_CLAIM_NOTE` 并 `emit('chat.claim',{claim:'task_create_receipt_unbacked',corrected:true})` | `claimCapture`（194-215），source=`chat.claim` | 模型空口声称「已记进待办/已建好/记好了」且确无落库 |
| `chat.claim`（通用动作声称） | `1344-1352`：`ran`（有工具/`spokenDone`/work.ok）为假且 `unbackedActionClaim` 命中 → 更正 + claim（动态文案归一成 `unbacked_cancel/reschedule/complete/create/action`） | 同上；`canonicalClaim` 防原文进 refs | 模型声称取消/改期/标完成/建提醒但本轮没真执行 |
| `chat.claim`（记忆空口） | `1353-1362`：非 AUTO_COMMIT 时 `unbackedMemoryClaim` | 同上（kind=memory） | 关 AUTO_COMMIT 且模型说「记下了」而无 remembered |
| `chat.claim`（产物/派工/能力） | `1292` artifact_unbacked、`1309` agent_task_dispatch_unbacked、`1318` task_create_receipt_unbacked（工具回执对账）、`1326` task_capability_denied、`1584` text_tool_call | 同上 | 对应对账失败 / 文本伪工具恢复 |
| `chat.guard` | `1275`：`createChatOutputGuard` 过滤命中 → `emit('chat.guard',{version,guards,violations,filtered:true})` | `guardCapture`（217-239）→ kind=claim，source=`chat.claim` | 模型输出命中固定屏蔽块且被过滤 |
| `artifact.created` / `artifact.generated`（工具产物） | `485`（规则产物 artifact.created）/ `1397-1402`（workPipeline 真产物补记）/ `1232-1233`+`1687`（工具循环 `runTools` 的 `onToolArtifact`） | `artifactCapture`（252-287），source=`chat.artifact` | 聊天生成文档/可视化成功 |

- 只在**真实聊天轮**捕获：`judgmentOn = judgmentWork && judgmentActor`，`judgmentWork` 需 `workMeta.turnId` 非空（`reply.js:1221-1231`）；离线 `prepareReply`/质检重写草稿无 turnId 不写盘。`workMeta` 由 `chat/context.js:391` 传入 `{turnId, conversationId, actor}`。
- 脱敏：只收枚举/ID/计数/短理由；`routeCapture` 的 reason 截断；`claimCapture` 动态 claim 归一成固定码；`artifactCapture` 只 hash/模板/docId/taskId/projectId/docVersion/来源/缺口计数 + 短模板摘要；`summary` 截 300、refs 标量 200、basis ≤8 条×200。
- fail-open：`captureChatJudgmentEvent` 内部 try/catch；`reply.js` 调用处再 try/catch；写盘失败不阻断回复（`recordJudgment` 用文件锁 waitMs 2000 + 原子写）。

### 2.2 为什么真机 claim=0（本轮 smoke）

- A 的写动作全部有真实结果：规则待办 `tool.started via:rule`+`tool.result ok:true`；模型待办 `tool.result task_create ok:true`；事件/例程 `event.created`/`routine.created`；「记住：我喜欢猫」走显式 memory；陈述走 AUTO_COMMIT（`memory.updated via:auto`）。`ran/taskBacked` 为真 → 三类 unbacked guard 都不触发。
- 没有输出守卫命中（正常回复不含屏蔽块）；无 route_failed（无 hop 超限/回环）；`artifact.created` 只进 artifact/route/memory 等类别，不是 claim。
- 所以 `counts.claim=0` 是正常的“没有假回执可纠正”，与 P1-E“真机 claim=0（未触发）”一致。

### 2.3 如需真机触发 claim（安全方案，**本轮未执行**）

在**副本**（独立端口/副本数据/副本 authn；不动生产）按以下任一方案：

**方案 A（推荐，确定性最高；让最终防线必然有机会命中）**
1. 副本实例 env：`TOMORROW_CHAT_TASK_RULE=0`（回退模型路径；否则显式待办被规则确定性建好，不会 unbacked）、`TOMORROW_QUALITY_V1=1`、正常三开关；新建一次性账号。
2. `POST /api/chat`，body：`{ text: '帮我记一件待办：周五前把报销单交给财务', conversationId: 'r4-claim', turnId: 'r4-claim-<unique>', noTools: true }`。
   - `noTools:true` 使本轮模型没有 `task_create` 等工具（`app/api/chat/route.js:39` 读取 `noTools`；`prepareReply` 按 `noTools` 不给工具）。task 意图（`ak7-task-explicit`）仍成立。
   - 若模型正文出现「已经记进待办里了 / 已建好待办 / 记好了」→ `taskUnbackedClaim(finalText)` 命中 → 追加更正 + `chat.claim {claim:'task_create_receipt_unbacked',corrected:true}`。
   - 若模型诚实说“没工具/没记上”（不命中 claim）→ 换句/重试 2–3 次，或改用句子「把周五的会议取消掉」「把任务『取快递』改到明天」（`unbackedActionClaim` 动态声称类；仍要模型真的空口声称）。
3. 验收：SSE 出现 `chat.claim` 且 `message.delta` 末尾含 `（更正：这一轮其实没把待办记上…）`；`GET /api/tomorrow/judgments?kind=claim&limit=50` 含 `kind:claim, source:chat.claim, refs.claim: 'task_create_receipt_unbacked', refs.corrected: true`，`summary='声明纠正：task_create_receipt_unbacked（corrected）'`；`judgments.json` 中该条不含用户原文/任务标题（refs 仅枚举/ID）。用另一账号 B 读 `/judgments?kind=claim` 应为空（owner 隔离）。
4. 若同时开 `TOMORROW_QUALITY_V1=1` 并想验证“重写成功”：关注 SSE `quality.precheck` 事件 / `run-ledger` quality 步骤；**claim 留痕不依赖重写成功**（捕获在 precheck 之前已经发生；重写可能把最终正文里的未落库声称换掉，但 `chat.claim` 条目仍在 `judgments`，这是“真实发生过 guard 命中”的留痕，不是最终文本）。

**方案 B（不依赖模型行为，仅验证捕获→落盘→读口→隔离链路）**
在副本数据上（单独进程，`STORE_DATA_DIR`/`TOMORROW_SQLITE_PATH` 指向副本；不启模型）：
```js
import { captureChatJudgmentEvent } from './server/tomorrow/judgmentLog.js';
import { collectJudgments } from './server/tomorrow/application/judgments.js';
const actor = '<副本一次性账号 ownerId>';
captureChatJudgmentEvent(actor, 'chat.claim', { claim: 'task_create_receipt_unbacked', corrected: true, kind: 'task' },
  { turnId: 'r4-scripted-1', conversationId: 'r4-scripted', routeId: 'rt-scripted' });
const r = collectJudgments(actor, { kind: 'claim' });
// expect r.body.count===1; item.source==='chat.claim'; refs.claim==='task_create_receipt_unbacked'; 无原文
```
再起/复用副本实例以该账号 cookie `GET /api/tomorrow/judgments?kind=claim` 复核（写盘走同一 `judgments.json`）。`server/tomorrow/judgment-capture.test.mjs` 已覆盖 capture/脱敏/去重/不落原文等脚本化场景（本轮未重跑全量 p5）。

**方案 C（输出守卫）**：让模型输出命中 `CHAT_GUARD_BLOCKS` 固定屏蔽块 → `chat.guard` → `guardCapture`（kind=claim）。屏蔽块内容/触发属安全对抗，不建议在内测真机随意试探；未做。

**不是 claim 触发器的**：`spokenDone`（用户说“做完了”→ 服务端真标完成，`ran` 含 `reply.spokenDone` → 反而是“有真实执行、不误判 unbacked”的通过路径，`reply.js:1343-1345`）；`TOMORROW_QUALITY_V1=1` 重写本身（见上）。

### 2.4 未做 / 建议

- 未在真机执行 §2.3（未用副本重启 `TASK_RULE=0`、未发 claim 场景）——R4 为 P2，本轮优先内测 Gate。建议开测后用一个内测副本账号按方案 A 跑一次，把 SSE `chat.claim` + `judgments?kind=claim` 存档；若模型不配合，用方案 B 固定捕获层证据 + 现有单测即可说明“捕获未坏，只是未触发”。
- 如需长期观测：`judgments` 已有 `claim` 计数；可在内测 dashboard 盯 `counts.claim`，但注意 §5 的 500 全 kind 共享上限。

## 3. artifact 读口 `counts` 混源 / 最小去重（评估，未改）

### 3.1 现状（代码 + 实测）

- `application/judgments.js:272-288`：从 `work-artifacts.json`（`listWorkArtifacts(actor,{limit:200})`）为每条 artifact 生成一条 `kind:artifact, source:'work-artifacts.json', summary:'生成文档/可视化：<title|hash>'`。
- 同文件 `309-316`：把 `judgments.json` 的**所有** log 条目原样 push（`source` 保留）；其中 `kind:artifact` 来自 `artifactCapture`（`judgmentLog.js:252-287`，`source:'chat.artifact'`，`summary:'生成产物：<template|文档>（<hash12>）'`）。
- 聊天产物两条捕获路：
  - 规则 `workAction kind=artifact`（`reply.js:485 emit('artifact.created')` + `1397-1402` 用真实 worked.artifact 再捕获）→ 进 work-artifacts 且进 log。
  - 工具 `generate_document` / `generate_visual_page`：`reply.js:1232-1233` `onToolArtifact`（在 `runTools` 1687 调用）→ 进 log（`chat.artifact`）；**R3 之后**同一成功产物还被 `chatArtifactRegistry.registerChatArtifact` 登记进 `work-artifacts` → 同一 hash 两处都有。
- 实测（`D:\r3tmp\run6\final-smoke-data`，最终 smoke A 账号 `own-3d8d710e…`）：
  - A：`work-artifacts` 3 条（`v2_hy0t3au…` 面板周报、`0N8oJbr5-x…` R3 任务上下文聊天文档、`qR078awrvJ…` R3 独立聊天文档）；`judgments.json` 中 A 的 `kind:artifact` log 2 条（正是两篇 R3 聊天文档，**2/2 hash 与 work-artifacts 重叠**）→ `GET /judgments` 的 `counts.artifact=5`，distinct 实际只有 3；`items` 中同 hash 会出现两条不同 source/summary（`work-artifacts.json` 与 `chat.artifact`），`counts.artifact` 多 2。
  - 全局（所有账号）：log artifact 6 条，6/6 hash 命中 `work-artifacts`（R3 前 chat.artifact 是唯一来源，R3 后变成双源；规则 artifact 之前也一直双源）。
- 另：`counts` 的统计口径（`judgments.js:318-325`）是先对**全部来源收集后的 `out`** 计 `counts`，再 `kind` 过滤/`limit` 分页；`total=filtered.length`、`items=slice(0,limit)`。所以 `counts` 与页内条数不一致是设计如此（不是丢数据），但双源重复会直接放大 `counts.artifact`。

### 3.2 最小去重建议（未实现；改动很小，适合开测后单独小批）

位置：`application/judgments.js` 的 `collectJudgments`（约 272-316 行）。
1. 在 work-artifacts 循环时收集 `seenArtifactHashes = new Set(hashes)`（并顺手按 hash 去重 work-artifacts 自身，防旧数据重复登记）。
2. 在 logEntries 循环 push 前：若 `it.kind==='artifact'` 且 `hash = it.refs.hash || it.refs.artifactId` 已在 `seenArtifactHashes` 中 → **跳过**（以 `work-artifacts.json` 那条为准：它有 createdAt/taskId/projectId/gaps/来源数；chat.artifact 的 hash 同样稳定）；否则照常 push（保留 R3 之前/未登记工具产物的 log-only 条目）。
3. 不改变 `chat.artifact` 落盘（仍保留真实 tool 生成留痕；只改读口聚合）；不改变 `counts` 语义（仍是收集全量），只是消除重复。
4. 建议单测（新增，不改旧断言）：
   - 同 hash 同时出现在 `workArtifacts` 与 `logEntries(kind=artifact)` → `counts.artifact` 只 +1、items 只 1 条、source 为 `work-artifacts.json`；
   - 仅 log 的 hash（未登记）→ 仍计入（不回归“未登记聊天产物也有判断留痕”）；
   - 同 hash 多条 work-artifacts（防御）→ 也只 1 条；
   - owner 隔离：A 的 hash 只对 A 去重，B 不受影响。
5. 如产品希望保留“两个来源”可审计：也可以合并成一条 + `basis` 追加 `judgment:chat.artifact`/`sources:[...]`，而不是丢信息；最小改动是跳过重复 log 条。

> 注：未改 `judgments.js`/`judgmentLog.js`（P2 评估范围；本轮写范围也不含它们）。上面的数字证明问题真实存在且不阻断：读口仍 200、owner 隔离 OK；只是计数/条目重复。

## 4. `routeId` 派生：代码事实与生产实际（目标派生）

- 计算：`intentRouter.js:251-262` `routeIdOf(meta,target)`：
  `seed = [meta.conversationId || '', meta.turnId || '', hop(默认0), target || ''].join('|')`；`'rt-' + FNV-1a32(seed).toString(36)`。注释明确：**只做本轮回执关联，不是安全凭据**。
- 归一化：`reply.js:362-371` / `intentRouter.js:264-275` `normalizeRouteMeta`：缺省 `turnId:null, conversationId:null, hop:0, maxHops:3, via:[], nowMs`。
- **调用链缺口**：`server/tomorrow/chat/context.js:391` 只传 `workMeta: { turnId, conversationId, actor }`，**未传 `routeMeta`**（`prepareReply` 调用参数里没有 `routeMeta`）；`reply.js:844` → `normalizeRouteMeta(null)` → conversationId/turnId 均为 null、hop=0。
  → 生产 `routeId = 'rt-' + digest('||0|' + target)`：**只由 target 决定**，同一 target 跨轮/跨会话/跨账号同号（实测：多个 task_create 轮 `tool.result.handoff.routeId` 都是 `rt-i4o3md`；`intent.route` 的 event 为 `rt-15ic826` 等，均与 target 一一对应）。
- 影响：
  - 不能把 `routeId` 当“本轮唯一回执编号/幂等键/防重放”；它只是“目标代码”，同 target 必然碰撞（这是设计内的 FNV32，不是 bug；但注释“部署端坐标(conversation/turn/hop)”在聊天入口未兑现）。
  - 当前 capture 去重键首位用 `c.turnId`（来自 `workMeta.turnId`，由 `chat/context.js` 每轮传入，`app/api/chat/route.js` 校验 1–64 字符）→ routeId 碰撞不会导致生产 judgment 误去重；每条 route 判断仍按 `turnId` 区分。
  - 若未来有调用方 `routeMeta` 传了 hop/via 或没有 turnId，则 routeId 会随 hop/target 变；缺 turnId 时 `captureSeen` 回退用 routeId → 不同轮同 target 会被当重复而丢 route 留痕（当前真实聊天都有 turnId，不会发生；离线 prepareReply 不写盘）。
- 建议（未做）：要么在 `chat/context.js` 传 `routeMeta: { conversationId, turnId, hop: 0 }` 让 routeId 兑现“每轮坐标”；要么把注释/契约改成“routeId=target 代码，仅用于同轮事件关联；唯一性用 turnId”。并补一条测试锁定生产入口下同 target 两轮 routeId 相同/不同 target 不同，避免后人误用。

## 5. 500 条上限：全 kind 共享 + 淘汰顺序 + counts 口径

- `judgmentLog.js:22` `JUDGMENT_MAX_PER_ACTOR = 500`；`recordJudgment`（67-88）：把新条目 push 到 `state.items` 末尾 → 取该 actor 的全部（不分 kind）→ 超出 500 时 `mine.slice(0, mine.length-500)` 丢弃**最早入队**的（按文件内 append 顺序；`readJudgmentLog` 读出时才按 `at` 倒序）。
- 因此是**全 kind 共享一个 500 配额**：route（每轮非 chat 意图 1 条，内测日常最多）会与 memory/task/event/artifact/claim/verifier 争夺；高频后旧 claim/旧 artifact 可能先被挤掉；没有按 kind 的保留配额/单独上限。`captureSeen` 上限 4096 也只是去重表，不是存储配额。
- 读口：`readJudgmentLog` 全量读该 actor 的 log（最多 500）按 `at` 倒序；`collectJudgments` 另外叠加 memory/task/event/artifact/verifier 多源，`counts` 是叠加后的全量；`GET /judgments` 默认 limit 50、最大 500（`JUDGMENT_DEFAULT_LIMIT/MAX_LIMIT`），`kind` 过滤发生在 counts 之后（`counts` 仍含全部 kind）。所以“counts 显示 500 条但只给 50 条”是分页，不是丢；但 claim 被 route 挤出后 counts.claim 也会降。
- 风险/建议：内测规模单人 500 条够用但非无限；如要长期审计，建议（a）按 kind 配额（如 route 上限 200、claim/artifact 保留 100）或（b）单独文件/分片；当前不做。可在 dashboard 看 `counts` 与 `readJudgmentLog` 容量；若要验证边界，补单测：写入 501 条混合 kind → 最旧被淘汰、新条在；route 占满 500 后 claim 是否还能进（当前：能进，挤掉最旧 route；若最旧全是 route，claim 不会被挤——但随后新 route 又会把最旧 claim 挤掉；所以“保留配额”才可靠）。

## 6. 跨进程/重启同 turn 去重边界

- 去重表 `captureSeen`：`judgmentLog.js:120` `const captureSeen = new Map()`（模块级，进程内）；`recordCaptured`（289-308）先查 key，写入成功才 `set(key,1)`；`size > 4096` 删 `keys().next().value`（最早插入的 key）。key = `[kind, actor, turnId || routeId || 'no-turn', 其余(routeId/claim/hash…)]`。
- 结论边界：
  1. **只在同一 Node 进程生命周期内有效**。进程重启/多实例/滚动发布后，内存 Map 清空；同一 `turnId` 的 `intent.route`/`chat.claim`/`chat.guard`/artifact 事件若再次到达（客户端重试同 turnId、回放、代理重放），`captureSeen` 不会命中 → `recordJudgment` 再 append 一条（落盘不按 key 判重）→ 重复判断条目。当前前端每轮生成新 turnId，正常不会重放同 turn；detach/续看走 runBuffer 不重新生成；因此是边界风险而非现网已发生问题。
  2. **4096 条后淘汰**：长生命周期单进程超过 4096 个不同 key 后，最旧 key 被移出，重放更早的 turn 可能再写；内测规模通常远小于 4096（每轮最多 route+claim+artifact 几条）。
  3. **无 turnId 回退 routeId**：离线/直接调用不写盘（无 workMeta.turnId）；若将来有别的入口传了 `workMeta.turnId` 为空的 context 或绕过，key 会退化为 routeId（生产是 target 常量）→ 同 target 不同轮会被误当重复而不再记。生产当前 `chat/context.js` 传的 turnId 来自请求且必填-ish（route.js 校验 1-64）→ 实际不触发。
  4. 多实例共享同一数据目录：两个进程各自 Map 独立，同一 turn 在两个实例上处理（不应发生）会各写一次；且 `recordJudgment` 的文件锁是跨进程的（withFileLock），不会写坏文件，但去重不跨进程。
- 建议（未做）：要严格跨进程去重，可在 `recordJudgment` 落盘前按 `(actor, kind, turnId/key)` 查已有条目（或独立 `dedupe` 字段），或接受“judgments 是观察日志，可能重复”并在读口按 key 去重；同时给 `captureSeen` 加 TTL 而非纯容量淘汰。当前把它当“有界近似去重”写进契约即可。

## 7. `TOMORROW_QUALITY_V1` 口径评估

- 现状：`inject-switches.ps1` 与 `start-3803.ps1` 均把 `TOMORROW_QUALITY_V1=1`；本轮 3803 实测=1。`quality/precheck.js`：开启时 `createQualityPrecheck().run` 包住 `turn.generate`，收集 `message.delta/chat.claim/chat.guard`，`measureChatOutput` 判定；若“明显没做成却声称/产物链接不实”等 → 模型重写一次 → 通过才发；失败回退 redis 版本并落 `quality.precheck` 观察事件。`checkById/checkIdOfClaim` 认 reply.js 发出的具名 claim（`artifact_claim`/`dispatch_claim` 等）。
- 与 R4 的关系：
  - claim 留痕在 `generateReply` 的 `emit` 包装中先于 precheck 完成（`reply.js:1235-1243`；precheck 是外层包装）；所以即使 precheck 重写成功，原始 `chat.claim` 仍会进 judgments（真实发生过 guard 命中）；重写成功不等于“claim=0”。
  - `spokenDone`：`reply.js:1343-1345` `ran = tools.length>0 || reply.spokenDone || result.work.ok`；spokenDone 是“用户说做完了→服务端真标完成”的合法执行，不会触发 unbacked claim；不是 claim 来源。
  - 质检重写在真机上的验证（本轮未做）：可在副本用会触发 claim 的场景（§2.3）观察 `quality.precheck` 事件/`run-ledger` 的 `quality.*` step 与最终文本是否不再含未落库声称；`judgments?kind=claim` 仍应有 1 条。本轮 smoke 中 A 的 `judgments` 无 `quality.precheck` 相关证据，claim=0；不以此宣称“重写成功”。
- 建议：内测保持 `TOMORROW_QUALITY_V1=1`（已是部署现状）；若异常（误重写/延迟）回滚 `0`（见 `r1-env-checklist.md` §6）。R4 不调 quality 代码。

## 8. 未做清单 / 后续（R4 后置）

- 未改任何 R4 相关代码（`judgments.js`/`judgmentLog.js`/`reply.js`/`quality`）；未新增测试（§3.2 给了最小去重测试清单，§4/§5/§6 给了边界测试建议）；未跑全量 p5（按分工只跑 `chat-task-rule.test.mjs`）。
- 未做真机 claim 触发（§2.3）与质量重写真机验证；未验证 500 条真实打满（仅代码/数据核对）。
- 建议后续小批（开测后，不阻断）：
  1. `collectJudgments` artifact 去重 + 单测（§3.2）——用户可见的 `counts` 更准（1 小时级小改）。
  2. 二选一收口 routeId：生产传 `routeMeta` 使其每轮唯一，或改注释/契约（§4）。
  3. `recordJudgment` 持久去重或读口按 key 去重 + 按 kind 配额（§5/§6）。
  4. 一次副本真机 claim 场景存档（§2.3 方案 A）；如模型不配合就用方案 B 脚本化 + 现有单测。
- R4 相关既有测试（未在本次重跑）：`server/tomorrow/judgment-capture.test.mjs`、`judgment-*.test.mjs`、`judgments` route 测试等；本轮 smoke 的 `cold.judgments`（total=30，claim=0，source 混源计数见 §3）可作为最新真机只读佐证。
