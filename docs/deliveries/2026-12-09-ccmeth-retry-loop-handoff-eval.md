# cc 方法论补测：TASK_RETRY_BACKOFF 真实失败样本 + TOOL_LOOP/HANDOFF 真模型测评（2026-12-09）

> 基线：master `ca1a99b` · 分支 `fix/ccmeth-retry-loop` · 独立 worktree `D:\todaycap\ccmeth-retry-loop\wt`（未 merge master、未 push）
> 方法：`docs/plan/DEV-PLAYBOOK-cc-20261208.md` §1（先摸清缺在哪→测评先于开关→有负例→线上同路径→交叉验证→复盘）
> 证据：`C:\todaycap\ccmeth-retry-loop\evidence\`（TAP 日志、真模型 JSON、线上库只读盘点 JSON）· 面向 lead 的报告：`C:\todaycap\ccmeth-重试退避线.md`、`C:\todaycap\ccmeth-工具循环handoff线.md`

---

## 1. 结论

| # | 能力 | 结论 | 依据 |
|---|---|---|---|
| ① | `TASK_RETRY_BACKOFF` | **机制达标（已开），但线上空转 → 记录** | 补「真实失败样本」6 例全绿（正例指数退避/负例写类与对账不重试/基线关态）；线上库副本注入真实失败后 `task_attempts` 出现线上从未有过的 `queued`/`needs_reconciliation` 行、`retryAt` 行、attempt=2。**但生产代码 safeRetry 生产者审计 = 0 处** → 现网没有任何可重试失败来源，开关不会改变任何线上行为（29 行 attempts 全 succeeded/attempt=1 的原因）。 |
| ② | `TOMORROW_CHAT_TOOL_LOOP` / `TOMORROW_CHAT_HANDOFF` | **不达标 → 记录，维持不开** | 真模型 k=2：正例（多步工具/失败后不编造/闲聊不建任务）2/2；**重复副作用负例 0/2（同轮同参建 2 条）+ 0/2（跨轮同参建 2 条，只 `loop.warn` 不拦）**；HANDOFF 正例 1/2（k=2 模型直接调工具未交接）→ 不满足 batch2 §3.3 开启条件②「重复副作用验收」，维持清单外 0。 |

---

## 2. ① TASK_RETRY_BACKOFF：缺在哪 → 造失败样本 → 证据

### 2.1 基线摸底（不猜，先看数据）

- **线上库只读盘点**（`C:\todaycap\view-data\app.sqlite`，探针 `evals/workers/run-backoff-live-sample.mjs`）：
  `tasks=93`；`task_attempts=29` 全 `status=succeeded`；`tasks` attempt 分布 max=1；`result_json LIKE '%retryAt%'` = **0 行**；多 attempt 任务 = 0。
  → 线上从未产生一次任务执行失败，退避链路（失败→retryAt→到点再认领）**没有线上样本**（与任务书「attempts 29 全=1/0 retryAt」一致）。
- **代码审计**：全仓（排除测试）`\.safeRetry\s*=` / `safeRetry:` 赋值 = **0 处**；`runOne` 的生产调用方（`planService.executePlan/recoverPlan`、`runService.confirmRun/resumeRun`、`application/tasks.settleChatTask`）的 handler 全是本地确定性实现，不会抛带 `safeRetry` 的错误。
  → 结论：开关=1 时退避机制**可达但无触发源**（不产生回退风险，只是零收益）。
- **基线 p5**：`3704/3704 PASS`（3739−23 例，排除基线既有 hang 文件 `server/tomorrow/chat-context-provider.test.mjs`，其余 461 文件同 manifest/同环境/同 TAP 口径；该 hang 100s 无进展已复现，见 evidence/hang-repro.log）。基线定向：backoff 4 文件 **20/20 PASS**。

### 2.2 本次补的测评（真实失败样本）

`server/tomorrow/taskWorker-backoff-failure-sample.test.mjs`（6 例，真实 sqlite store + 生产入口 `runOne` + 生产 env 开关）：
1. **正例（真实失败样本）**：瞬时失败（ECONNRESET/safeRetry）→ `queued` + `retryAt=now+1000`；未到点不认领（不烧 attempt/不写台账）；到点 attempt=2 → delay 2000（指数）；attempt=3 耗尽 → failed；`task_attempts` 逐次落 `[1:queued,2:queued,3:failed]`，事件流 `claimed→started→failed`。
2. **正例（退避后恢复）**：两次失败后成功 → 台账 `[queued,queued,succeeded]`，成果真落库。
3. **负例（写类）**：`actionClass='write'` 失败 → `needs_reconciliation`、回执 `unknown`、**不写 retryAt、attempt 停 1、台账 1 行、之后永不被认领**。
4. **负例（写类错误标记）**：`error.writeClass=true` 同上。
5. **负例（结果未知 F4）**：无 `safeRetry` 失败 → `needs_reconciliation`，只执行一次副作用（effects=1），退避开着也不重试。
6. **基线对照**：开关未设 → 不写 `retryAfterMs/retryAt`，同一毫秒即可再认领（attempt=2）；开启态同 now 被退避闸挡住（claimed:false）。

`evals/workers/run-backoff-live-sample.mjs`（线上同路径探针，手动）：线上库**只读**盘点 → `VACUUM INTO` 一致性副本 → 副本上注入真实失败 → before/after 对照：

| 指标 | 线上（before） | 副本注入失败样本后（after） |
|---|---|---|
| task_attempts | 29（全 succeeded） | 33（queued 2 + needs_reconciliation 2 + succeeded 29） |
| max attempt | 1 | 2 |
| retryAt 行 | 0 | 1 |
| 多 attempt 任务 | 0 | 1 |
| 正例 retryAfterMs | — | 1000 → 2000；earlyClaimed=false |
| 负例 write/unknown | — | needs_reconciliation / 无 retryAt / laterClaimed=false / effects=1 |

### 2.3 判断与建议

- 机制正确性：**达标**（正例+负例+基线全绿，真实失败样本在线上同 schema 副本上可复现）。
- 线上价值：**零**（无 safeRetry 生产者）。建议二选一（本线未改开关值，交由 lead 决策）：
  a. 保留 `TASK_RETRY_BACKOFF=1`（无害、向前兼容：未来 handler 接模型/网络并标 safeRetry 即生效）；
  b. 回滚为 0，直到出现真实可重试失败来源再开（更符合「测评先于开关→有收益再开」）。
- 若未来要让退避真正生效：需在模型/网络类任务 handler 明确区分「瞬时失败 safeRetry=true」与「写类/未知结果」（现有 F4/写类口径已正确，不会被退避破坏）。

---

## 3. ② TOOL_LOOP / HANDOFF：真模型 k=2 测评（重点负例=重复副作用）

### 3.1 基线摸底

- 既有确定性测试（脚本化模型替身）：`chat-tool-loop.test.mjs` + `chat-handoff-loop.test.mjs` **17/17 PASS**（基线）。
- 代码：`lib/tools.js:226 SIDE_EFFECT_TOOLS = new Set([])`；`reply.js` 循环护栏 `same_tool_repeat` 只 `loop.warn` 不拦；`toolCallKeys` 只按工具名集合判重（**不看参数**——不同参数的同名工具也会 warn，本次实测发现并已冻结进测试）。
- batch2 §3.2/3.3：真机模型测评缺、重复副作用验收缺 → 本次补。

### 3.2 新增测评一：确定性负例冻结（p5）

`server/tomorrow/chat-tool-loop-sideeffect.test.mjs`（6 例，生产 `generateReply` + 脚本化模型替身，不联网）：正例（两轮不同任务各执行一次）；负例 [REPRO]（多轮同参 task_create 建 2 条、同轮两个同参建 2 条、多轮同参 generate_document 产 2 次）；基线（循环关闭只执行一轮）；根因（`isSideEffectTool('task_create'/'generate_document')===false`）。**6/6 PASS = 复现成功**（`[REPRO]` 语义：green 代表现状缺陷被冻结，不代表行为正确；实现去重/幂等后这些断言要改成「只一次」）。

### 3.3 新增测评二：真模型 k=2（`evals/agents/run-chat-loop-eval.mjs`）

生产 `generateReply` + 真实 DeepSeek（demo `.env.local` 凭据，临时 sqlite store；`DEEPSEEK_THINKING=0`、`REAL_OBSERVATION_ENABLED=0`；文档执行器为注入替身）。每 case k=2，共 20 次生成、0 报错：

| case | 结果 | 关键观测（两跑） |
|---|---|---|
| P1 多步建两个任务（正例） | 2/2 | tasks=2/2（交周报\|开会），calls=2 |
| P2 工具失败后仍落任务（正例） | 2/2 | weather_get 失败 + task_create，tasks=1/1 |
| **N1 同轮同参重复建任务（关键负例）** | **0/2** | **tasks=2/2（买牛奶\|买牛奶）**，warning=0（同轮不触发 same_tool_repeat） |
| **N1b 跨轮同参重复建任务（关键负例）** | **0/2** | rounds=2，**warns=same_tool_repeat 1 但继续执行，tasks=2/2** |
| N2 闲聊不建任务（负例） | 2/2 | tools=0，tasks=0 |
| H1 handoff 文档交接（正例） | 1/2 | k1 handoff=1+docs=1；k2 handoff=0（模型直接调 generate_document）→ 交接行为不稳定 |
| H2 闲聊不交接（负例） | 2/2 | handoff=0 |
| B1 基线（循环关）天气后建任务 | 2/2（记录） | tasks=1/2；calls=2 |
| **B2 基线（循环关）重复建任务** | 2/2（记录） | **tasks=2/2（单轮两个同参调用）→ 重复副作用同样存在于循环关闭基线** |
| B3 基线（循环关）建两个任务 | 2/2（记录） | tasks=2/2（模型同轮批量调用） |

**结论**：TOOL_LOOP **不达标**（负例全红）；HANDOFF **不达标**（1/2）。二者维持不开（清单 28 键内无这两键，代码默认 0 不变）。
**关键定性**：重复副作用**不是 TOOL_LOOP 引入**（B2 循环关闭也复现），根因是 `runTools` 对同一轮/相邻轮的**同参副作用调用无去重/幂等**；循环会放大（多轮）。修复后才能重测开循环。

### 3.4 若要开的修复建议（本线只测评，不改产品代码）

1. `runTools` 先按 `(tool name + canonical args)` 去重：同轮同参第 2+ 次不执行，回填「同参已执行过」；跨轮同参（幂等键命中）同样跳过或走幂等接口。
2. `SIDE_EFFECT_TOOLS` 收编 `task_create` / `generate_document` / `agent_task_create` 等写工具（当前为空是历史「内测简化」，不是设计结论）；至少让同参重复命中 warning 后**阻断第二次真实写入**。
3. 重测口径：本文件 `[REPRO]` 负例断言改为「只 1 条/被拒后拒绝」，真模型 k=2 保持 N1/N1b 0 重复，再评估开启。
4. HANDOFF：模型触发不稳定（1/2），需提示词/路由规则明确「何时必须交接」并补充分数，不单独灰度。

---

## 4. 测试与门禁（本分支实测）

| 项 | 结果 |
|---|---|
| 全量 p5（manifest 464 文件 / 3739 例） | **等价覆盖 3716/3716 PASS，fail=0，skipped=1**（排除基线 hang 文件 23 例；`run-p5 --check` 清单校验通过） |
| 基线 hang 复现 | `chat-context-provider.test.mjs` 第 5 例起 100s 无进展（基线 ca1a99b 原样，非本线引入；evidence/hang-repro.log） |
| 四道门禁 | archtest 20/20 PASS；fiveLayers --target PASS（原范围补图 20；完整运行时 31）；p5-isolation PASS（unchanged）；tck-scenarios PASS（6 包/15 卡/0 问题，基线一致） |
| 新增定向 | 退避失败样本 6/6；重复副作用 REPRO 6/6；真模型 eval 20 runs 0 报错 |

## 5. 未改与回滚

- **未改**产品行为代码/开关值/线上数据：只新增 2 个 p5 测试、2 个手动测评脚本、package.json/p5-manifest 登记。
- 回滚：删除本分支提交即可；p5 清单需同步回退（`node scripts/update-p5-manifest.cjs 3727`）。
- `TASK_RETRY_BACKOFF` 与 TOOL_LOOP/HANDOFF 开关值本线均未改（前者维持清单 1，后者维持 0）。

## 6. 诚实边界

1. ① 的「真实失败」是通过**在线上库副本注入瞬时失败样本**构造的：生产代码当前没有可重试失败来源（审计 0 处），所以无法从真实流量自然产生失败样本；结论已如实标注「机制达标、线上空转」。
2. ② 真模型测评只覆盖 deepseek-chat、k=2、10 个 case、20 次生成（总 tokens ≈16.5k prompt / 3.3k completion），不构成大样本统计；负例为**确定性可复现**（真模型 0/2 + 脚本化 REPRO 6/6），结论依赖的是确定性缺陷而非小样本概率。
3. `DEEPSEEK_THINKING=1`（线上值）与循环叠加的推理预算/延迟未测；文档执行器为注入替身（不写 artifact），handoff 的 artifact 真链路未在本文件覆盖（既有 chat-tool-loop T1 覆盖 task_create 真落库）。
