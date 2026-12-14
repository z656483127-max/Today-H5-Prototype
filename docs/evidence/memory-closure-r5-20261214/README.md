# 第五轮 · 记忆收口（P0-R1 长历史「已记进待办」假回执修复 + P1-R2 pending 最小标记）· 证据

> 分支：`dsh/r5-fake-receipt-20261214`（基于 `origin/master 407de081`，含 `2446ef91` 回灌 docs / `ea08687f` 热修）。
> 边界：只改 `server/**`、`app/api/**`、`scripts/**`、`docs/**`；**不改 `public/**`、不写生产 `C:\todaycap`、不部署 3803、不 push master**；保留演示链 `task-mxni1e6k-bjt1` / artifact `k3j2WMn…` / facts 69。
> 真机：**副本** `D:\r3tmp\run5\after2-data`（`C:\todaycap\view-data` 09:09 只读拷贝，`messages.json` conv `76` 去掉上次失败那轮 = 686 条长历史；含保留演示链）+ 隔离 **3820**（`D:\node.exe server-3803.js`）+ 真实模型 + **三开关齐开** `AUTO_COMMIT=1` + `SIDE_MEMORY=1` + `EXTRACT_AUTO_APPLY=1`。
> 契约：[2026-12-14-记忆收口-第五轮-契约增补.md](../../plan/2026-12-14-记忆收口-第五轮-契约增补.md)；复现脚本：[evidence-r5-r1-repro-20261214.mjs](../../scripts/evidence-r5-r1-repro-20261214.mjs)。

## 0. 文件
| 文件 | 内容 |
|---|---|
| `r1-repro-before-3x2.json` | 修复前（master 407de081）：长历史 3 变体 ×2（6 次）— 3 真建、3 如实已有、**假回执 0/6**；fresh 对照因演示链同名任务答已有（未新建） |
| `r1-repro-before-stress.json` | 修复前：额外 8 条唯一待办句（同一长历史）— 6 真建、1 澄清（chat fallback）、**1 假回执**（1/8 = 12.5%；旧 guard 只追加更正，假措辞仍在开头） |
| `r1-repro-after-3x2.json` | 修复后（最终代码）：长历史 3 变体 ×2 — **3 真建（确定性 rule/loop=0）+ 3 幂等已有 + 0 假回执**；fresh 对照真建 1 |
| `r1-repro-after-stress.json` | 修复后：额外 8 条 — **8/8 真建（全部 rule/loop=0）**、0 假回执 |
| `r1-after-controls.json` | 修复后：4 条新任务落库明细（memoryRefs/anchors）、同 turn 重试（200 replay、任务数不增）、非 task 控制 5 条（memory/event/routine/chat/document 均 0 新任务） |
| `r2-pending-hold.json` | R2 真机（3820 副本，人工把 2 条问句候选写入副本 pending 后 GET extract）：`holdReason`=`non_statement_pending` / `non_statement_origin_pending`、`nonStatement:true`（只增字段；副本数据，不生产） |
| `p5-tail.txt` | 最终 p5 尾部（4682 tests） |
| `scripts/evidence-r5-r1-repro-20261214.mjs` | 复现/回归主脚本（3 变体 ×2 + fresh 对照）；`R5_BASE`/`R5_OUT`/`R5_CONV` 可覆盖 |
| `scripts/evidence-r5-r1-stress-20261214.mjs` | 额外 8 条唯一待办句压力集（`STRESS_BASE`/`STRESS_OUT`） |
| `scripts/evidence-r5-r1-controls-20261214.mjs` | 修复后任务明细/同 turn 重试/非 task 控制 |

## 1. 复现（修复前）
- 副本：`D:\r3tmp\run5\repro-data` ← 生产只读拷贝；把 `messages.json` 的 conv `76` 末尾 2 条（上次失败那轮：user「帮我记一件待办：周末带豆包去洗澡」→ assistant「…已经记进待办里了。」）去掉 → 686 条历史。任务库保留演示链 `task-mxni1e6k-bjt1`「带豆包去洗澡」（另一会话）。
- 真实模型 3820，三开关齐开；`scripts/evidence-r5-r1-repro-20261214.mjs`：
  - **3 变体 ×2**：`#1/#3/#5` 真调 `task_create` 各新建 1 条（`loop=1`，tool.started/result）；`#2/#4/#6` 未调工具但回复「这条已经在任务页里了…没有再建」——同轮之前已建成，属**如实已有态**，非假回执；假回执 **0/6**（首轮未复现）。fresh 对照同句：演示链已有同名任务 → 回「已经在任务页里了」未新建（也不算假）。
  - **额外 8 条唯一标题待办句**（`r1-stress.mjs`，专为避免"已有同名"掩盖）：6 真建、1 澄清（`帮我记一件待办：下周一给阳台的绿萝换盆` → composerRoute=chat → `ak7-chat-fallback` → 模型反问，无工具；诚实失败）、**1 假回执**（`记个待办：下周二中午和王师傅约看车位` → `loop=0`、无 `task_create`、新任务 0，回复「已经建好，在任务页能看到…（更正：这一轮我其实没动任务…）」；旧 `unbackedActionClaim` 追加了更正，但假完成措辞仍在流式正文开头）。**命中率 1/8 = 12.5%**；lead 3803 的「已经记进待办里了」措辞旧 guard 完全不覆盖（无更正）。
- 结论：长历史模型**有时**不调工具直出文本→假回执（lead 实证 + 压力集 1/8 + 旧 guard 已知漏词）；3×2 未命中属正常采样波动，不足以否定问题。

## 2. 修复后（最终代码，干净副本 `after2-data` + 重建 3820）
| 验收项 | 结果 |
|---|---|
| 长历史 3 变体 ×2 | **假回执 0/6**；**真新建 3**（#1「带豆包去洗澡」#3「把报销单交给财务」#5「把合同寄给客户」：全部 `rule=true`、`loop=0`、`tool.started/tool.result`（`tool=task_create`, `via=rule`）、100% 落库；~0.4–0.6s、零模型调用）；**幂等已有 3**（#2/#4/#6「这条待办已经在任务页里了：…——没有重复建」，无新 task、无假完成）；诚实失败 0；其他 0 |
| 全新会话同句 | **真新建 1**（`r5-fresh-…`，`rule=true`，memoryRefs 3） |
| 任务落库 / P1-D 链接 | `task-mxnjjgqg-t0el`（conv 76，带豆包去洗澡，memoryRefs 3，anchors workRefs 4）；`task-mxnjjkye-l03p`（把报销单交给财务，memoryRefs 2，anchors 5）；`task-mxnjjpc3-3lzs`（把合同寄给客户，memoryRefs 3，anchors 4）；fresh `task-mxnjjtq5-ncy1`（memoryRefs 3，anchors 4）；`createdAt`/`conversationId` 真实 |
| 同 turn 重试 | 重发首轮 turnId → **200 replay**（`turn.started → message.delta → turn.completed`，无 tool/task 事件），**任务数不增**；p5 T-R1d 另在真实 store 断言同 turn 任务数=1 |
| 非 task 不误建 | memory `记住：我喜欢喝乌龙茶` → `memory.updated`，新任务 0；event `明天8点半提醒我上课` → `event.created + reminder.created`，0；routine `以后每天9点提醒我上课` → `routine.created`，0；chat `我上次让你提醒我什么来着？` → 普通回复，0；document `帮我写一份周报模板` → 既有 `intent.route(document)` + 无来源回复，0 |
| 额外 8 条压力集 | **8/8 真新建**（原先 chat fallback 的两条也走确定性：`给阳台的绿萝换盆`、`把借同事的充电宝还回去`）；全部 `loop=0`/`rule=true`；假回执 0 |
| 假回执 guard（残余路径） | p5 T-R1a：非显式任务句（`ak7-task-time-action`：`周五前把报销单交给财务`）脚本模型无工具回「已经记进待办里了」→ 追加「更正：这一轮其实没把待办记上…」+ `chat.claim {claim:'task_create_receipt_unbacked',corrected:true}`；T-R1b：「已经在任务页里了，没有再建一条」不追加更正/不发 claim |

## 3. 修法（详见契约 §2）
1. **确定性建任务**：新 `server/tomorrow/application/chatTasks.js`（L4）：`deriveChatTaskDraft`（剥命令壳/时间短语取标题 + `duePlan` 同口径）；`performDeterministicChatTask`（同会话+同标题+未关闭幂等 → duplicate；否则调用入口注入的同一个 `createTask` → due/项目/memoryRefs/settle 全一致；失败诚实文案）。`app/api/chat/route.js runWorkAction(kind=task)` 接线。
2. **路由接管**：`reply.js prepareReply` 对显式待办（`intent=task/ak7-task-explicit` 或 chat fallback 的显式待办句）→ `model.requestMode='rule'`、`workAction.kind='task'`（不调模型）；`deterministicTaskEligible` 要求显式待办/任务/记一下标记，排除复合/条件句（`帮我查一下…如果下雨就提醒我带伞` 仍走既有 T1/T5 多步工具链）；`workMeta.turnId` 存在才生效（旧单测/非真实轮零变化）；`memory/document/event/routine` 不抢（`帮我记一下，我喜欢猫` 仍 memory；`帮我记一件事` 仍 chat）。
3. **unbacked guard**：`taskUnbackedClaim`（只认动作声称：记进/记到待办、已建任务、记好了、已经建好…；不认已有态「已经在任务页里了」/否定/引用/记忆）；`closeWith` 在 task 意图且无 `tasksMade` 且无成功 `work{kind:'task',ok:true}` 时追加 `TASK_UNBACKED_CLAIM_NOTE` + `chat.claim task_create_receipt_unbacked`；不误伤 memory/event/routine/普通聊天。默认主路径已不出现假文本；guard 兜残余（开关关/时间动作任务/工具失败）。
4. **回滚开关**：`TOMORROW_CHAT_TASK_RULE`（default `'1'`，owner dsh，beta，reviewBy 2027-03-14）；`=0` → 显式待办句回模型工具路径（guard 仍生效）。env-registry/契约已登记。

## 4. 测试 / 门禁
| 项 | 结果 |
|---|---|
| 新 `chat-task-rule.test.mjs` | **7 pass**（draft；perform 新建/幂等/关闭/跨会话/失败诚实；prepareReply 长历史确定性 + 不误入 + chat fallback 接管 + memory「喜欢猫」不接管 + 复合天气不抢跑；开关=0；`taskUnbackedClaim` 正反例；generateReply 成功/重复/失败） |
| `chat-tool-loop.test.mjs` 新增 3 例 | T-R1a（guard 更正+claim）、T-R1b（已有态不误伤）、T-R1d（真实 POST route + 真实 store：显式待办零模型调用、长历史、真落库、同 turn/同句幂等、新会话可建）；合计 14 pass |
| 新 `extract-pending-hold.test.mjs`（R2） | **3 pass**：holdReason 判定（问句/寒暄/纯请求 vs 陈述/明说记住 14 句）；`annotatePendingHold` 只增 `holdReason`/`nonStatement` 不丢不改候选；hold 候选 `applyPendingCandidate` store 零触碰 |
| 相关回归 | `intentRouter`/`intent-unified`/`work-routing` 等 41 pass；`chat-dispatch-claim`/`chat-handoff-loop`/`chat-tool-loop-sideeffect`/`spoken-done`/`judgment-capture`/`work-round2`/`work-receipts`/`chat-task-change`/`task-board` 89 pass |
| 全量 p5 | **4685 tests / 4684 pass / 0 fail / 1 skip**（基线 4672 → R1 +10、R2 +3）；`package.json.p5TestFiles` **591**；`update-p5-manifest.cjs 4685` 已刷新；尾部 `p5-tail.txt` |
| tsc / build / db-check / arch | `npx tsc --noEmit` **0 错误**；`npm run build` **成功**（build2 用于最终 3820 真机）；`node scripts/db-check.mjs` **PASS**；archtest `layerReview`+`fiveLayers`+`env-registry`+`data-map` **21 pass / 0 fail** |
| 归层/登记 | `application/chatTasks.js` → L4（fiveLayers + layer-review + fix-layer-evidence）；env-registry 加 `TOMORROW_CHAT_TASK_RULE`；无新持久化文件；未改 public |

## 5. 未做 / 局限 / 风险
- **P1-R2 pending 治理只做最小标记**：`annotatePendingHold` + `GET /api/tomorrow/extract` 读出时只增 `holdReason`/`nonStatement`（不删候选/不改存储/不改行为；`public/**` 未改，前端可后续接）；3820 副本 `r2-pending-hold.json` 已验证（问句候选 `non_statement_pending`、原话问句→陈述候选 `non_statement_origin_pending`、`nonStatement:true`）；`autoApplyHoldReason`/`keptNonStatement`（ea08687f）保持；**上限/过期/TTL/批量清理/前端 UI 未做**；生产 pending 1 未动。见契约 §5。
- 确定性只覆盖**显式待办/任务/记一下**句式；裸「提醒我…」仍走 event/routine/模型；复合/条件句（查天气→提醒）不抢跑（既有 T1/T5 保留）。
- 标题/时间由规则派生：标题剥掉命令壳与开头时间短语（与模型可能不同）；`duePlan` 既有口径（如「周末」不解析 → dueAt=null，回执只按原话「周末」展示；「下周」精度 week）；同会话同标题未关闭幂等，**不同会话同句可各建一条**（fresh 对照即新建）；已 done/cancelled 同名任务不挡创建。
- guard 对已流式发出的正文只能追加更正（不能撤回）；默认主路径已确定性，不走假文本；`TOMORROW_CHAT_TASK_RULE=0` 时回到模型路径 + guard。
- 规则误判面：`deterministicTaskEligible`/`taskUnbackedClaim` 是中文正则；已用单测锁常见反例（已有态/否定/引用/记忆/复合）。chat fallback 接管只对真实轮（`workMeta.turnId`）生效；旧单测/非聊天调用不变。
- 生产未写/未部署；真机只在副本 3820（新建任务在副本）；保留演示链未动（`task-mxni1e6k-bjt1` / `k3j2WMn…` / facts 69）。

## 6. 复跑命令
```powershell
# 1) 起副本实例（示例）：3820 ← D:\r3tmp\run5\after2-data（生产 view-data 只读拷贝，conv76 去掉上次失败那轮），三开关齐开
#    启动脚本 D:\r3tmp\start5.ps1：PORT=3820 STORE_DATA_DIR=... TOMORROW_MEMORY_AUTO_COMMIT=1 TOMORROW_SIDE_MEMORY=1 TOMORROW_EXTRACT_AUTO_APPLY=1 REAL_MODEL_ENABLED=1 TOMORROW_CHAT_TOOL_LOOP=1
node scripts/evidence-r5-r1-repro-20261214.mjs          # R5_BASE/R5_OUT 可覆盖；3 变体×2 + fresh
STRESS_OUT=D:/r3tmp/r1-repro-stress-after.json node scripts/evidence-r5-r1-stress-20261214.mjs   # 额外 8 条
node scripts/evidence-r5-r1-controls-20261214.mjs      # 任务明细/同 turn/非 task 控制（需先 repro 写 r1-repro-after.json）
node scripts/run-p5.cjs
```
