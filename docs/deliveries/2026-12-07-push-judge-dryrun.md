# 推送接 L1 判断管线 · 观察期（影子模式）交付记录（2026-12-07）

- 归属：DSH 第 3 周 M1 影子模式第一步（`docs/plan/DSH-TASKS-20261207-还原Today.md` §2 M1「先影子模式，只记录不推」）。
- 基线：master `b460c79`；分支：`dsh/push-judge-dryrun`（独立 worktree，未改 master）。
- 一句话结论：**观察期记录管线已接**——新开关 `PUSH_JUDGE_DRYRUN` 默认开时，候选逐条跑 `judge/decide.decideTask`，把「推/不推 + reasonCode」写 `C:\todaycap\push-dryrun\<本地日期>.jsonl`，**不 claim 额度、不调推送通道、不写 deliveredToday**；显式 `=0` 恢复原真推路径。新测试 7 条；全量 p5 3324/3324 绿，架构门通过。

---

## 一、只读分析：现在的推送到底经不经过判断层？

### 1.1 候选与到期判据（`server/tomorrow/pushGuardian.js`）

- `duePushTargets`（原 L112 / 现 L119）：只认开放任务（`isOpenTask`）、排除刚点「延后」1 小时内（`taskSalience` phase=snoozed）、`dueAt` 落在 `(dueAt, dueAt+60min]` 到期窗口，按 dueAt 升序；**不读墙钟**（用入参 now）。
- `guardianTick`（原 L145 / 现 L258）的投递链：
  1. 前置：actor → 推送订阅/同意（`deliverySnapshot`）→ VAPID；
  2. 防打扰闸：`deliveredToday ≥ 5`（G8）、`interrupted ≥ 2`（G7）、defer9 偏好、90 分钟间隔（M09）——到期提醒有豁免口径；
  3. 候选：`readPushCandidates`（`openPushReview` + brake 复验 + 同日 dedup）+ 到期候选优先合并；
  4. 逐条：`recheckPushCandidate`（屏蔽链/禁提/稍后/打断等软约束）→ 同日 dedup → **`judgeSpeakForSend`** → 复验/已办完/延后 1h → `claimGuardianDelivery` 额度 → `pushService.deliver`。

### 1.2 判断层（`server/tomorrow/judge/decide.js`，J1）

- `decideTask`（L119）/`decideFeed`（L221）：四态裁决 `keep / reform / defer / drop` → `give_now / give_brief / later / skip`，含禁提、显式反馈、四参数 judge4（关系/时机/容量/情境）、偏好简洁、影子主题、屏蔽链等；**feed 路由**（`server/tomorrow/readModels/feed.js`）消费。
- 九态投递有两套 4→9 映射：`deliveryStates.js:81` `mapDecisionToState`（give_brief→push_reform、skip→no_delivery）与 `deliveryStates.js:298` `feedToDeliveryState`（feed 呈现口径：give_brief→pending、skip→suppressed/no_delivery）。
- 另有 `brakePolicy.judgeSpeakForSend`（L113）：按当前约束 gate + 到期豁免决定「此刻该不该开口」，不是 J1 的推荐裁决。

### 1.3 结论

**真实推送路径（guardianTick）没有经过 `judge/decide` 的 J1 判断层**，只走：
1. pushGuardian 自有规则（日上限/打扰感/间隔/defer9/snooze/dedup/到期窗口）；
2. `brakePolicy.judgeSpeakForSend` 的软约束 gate（+ 可选模型）。

因此 Today 9 态（push/no_delivery/deferred_dnd/suppressed…）在推送路径**从未产生**；这与既有取证口径一致（`docs/research/today-original-20261205/xgap-链路5.md:94`「推送路径未接 L1 判断管线；L1 代码存在但默认关闭」）。观察期的目标就是先把 J1 裁决跑起来、只记录不投递，积累 3 天后才能算与 Today 的一致率（M2）。

---

## 二、改动清单

| 文件 | 改动 |
|---|---|
| `server/tomorrow/readModels/pushJudge.js`（**新增**，L3 读取模型） | 开关解析（默认开）、影子日志路径/追加/当日去重读取、`buildPushJudgeContext`（复用 `readPushContext` 的反馈快照+屏蔽规则+场景，读一次任务/偏好/日历/日状态）、`judgePushCandidate`（调 `decideTask`）、`pushStateOf`（推/不推归一）、记录构造 |
| `server/tomorrow/pushGuardian.js` | `judgeDryRun`（现 L261）；三个防打扰闸的早退改为「观察期不早退」（现 L289/L298/L306）；候选确定后（现 L322）进 `observePushTick`（现 L157）：只读复演发送前闸、逐条判断、写日志、返回 `dryRun` 汇总——**不 claim、不 deliver、不写日计数**；真推路径原样保留 |
| `docs/env-registry.json` | 登记 `PUSH_JUDGE_DRYRUN`（feature-flag，default `"1"`）、`PUSH_JUDGE_DRYRUN_DIR`（storage-path，默认 null=代码内置 `C:\todaycap\push-dryrun`） |
| `package.json` / `scripts/p5-manifest.json` | 新测试登记 p5TestFiles；manifest cases 3317 → 3324（404 文件） |
| `scripts/p5-integrity.cjs` | 测试环境统一显式 `PUSH_JUDGE_DRYRUN:'0'`：既有推送冻结测试断言的是真推路径，按「冻结测试只增不改」纪律，不改测试、改测试环境默认值；观察期行为由新测试显式传 env 覆盖 |
| `server/tomorrow/archtest/fiveLayers.mjs` / `layer-review.json` | 新模块按职责归 L3（readModel），并补责任说明+活证据行 |
| `server/tomorrow/push-judge-dryrun.test.mjs`（**新增**） | 7 条测试：开关默认/显式关、日志路径、推/不推归一、默认观察期记录不推、同日去重、到期提醒只记录不推、`=0` 真推开关 |

### 2.1 开关语义

| 值 | 行为 |
|---|---|
| 未设置 / 空串 / 未知值 | **观察期（默认）**：跑判断层、写影子日志、不投递（安全侧：误读开关的代价是少推一条，而不是打扰用户） |
| `1` / `true` / `on` / `yes` | 观察期（显式） |
| `0` / `false` / `off` / `no` | 关闭观察期，走原真推路径（同意/订阅/额度/发送全不变） |

### 2.2 影子日志

- 路径：`C:\todaycap\push-dryrun\<本地日期 YYYY-MM-DD>.jsonl`（`localDayKey` 同源）；测试/排障用 `PUSH_JUDGE_DRYRUN_DIR` 覆盖；非 Windows 平台默认落系统临时目录（CI 用）。
- 两种行（JSONL，一行一条）：
  - `kind: "push_dry_run"`：每个候选一条（`at/day/actor/taskId/taskName/dueAt/dueEntry/wouldPush/pushState/reasonCode/reason/judge{verdict,decision,form,code,suppressed,muted,params,tags}/judgeError/pipeline{wouldAttempt,blockedBy,reason}`）；**推/不推** = `wouldPush`，`pushState` 按 Today 9 态推送路径可达子集归一（keep/reform→push、defer→deferred_dnd、判断层 drop→no_delivery、用户约束/静音→suppressed、判断不可得→unknown）。
  - `kind: "push_dry_run_tick"`：每 tick 每 actor 一条汇总（`routeMode/dueChannel/gate/entries/held/deduped/decisions/logged/dedupedObservations/writeErrors/logPath/judgeContextError`），供 M2 算打扰计数与观察覆盖率。其中 `routeMode/dueChannel` 显式标注到点通道覆盖口径：`legacy`=到点候选已合并观察（`merged_due_push_targets`）；`routed`=候选管线开会旁路到点判据（`bypassed_by_candidate_pipeline`，风险 d，见 §四-7），M2 据此区分"没看到到点候选"与"判断层不给"。
- 同日同一 `actor+taskId` 只记一条（dry-run 不 claim 投递额度，不能靠投递账本去重，改为读当天日志去重）；跨天各记一条。

### 2.3 默认路径实测（自检后已清理，未给观察期留假数据）

```
default log path = C:\todaycap\push-dryrun\2026-12-07.jsonl
dryRun = true | sent = 0 | wouldPush = true | reasonCode = ALL_FIT
file exists = true
records written = 2
{"kind":"push_dry_run","actor":"dryrun-path-selftest","taskId":"plan-de6372e42b35d15b","pushState":"push","wouldPush":true,"reasonCode":"ALL_FIT","day":"2026-12-07"}
{"kind":"push_dry_run_tick","actor":"dryrun-path-selftest","day":"2026-12-07"}
cleaned default dir = C:\todaycap\push-dryrun
```

---

## 三、测试与门禁（本轮实测）

| 项 | 结果 |
|---|---|
| 新测试 `server/tomorrow/push-judge-dryrun.test.mjs` | **7/7 通过** |
| 推送相关既有冻结测试（pushGuardian/guardian-delivery/push-due-reminder/judgment-fix-p1/task-page-actions/t25/routes-domain/five-blocks/push-production-chain 等 13 文件，`PUSH_JUDGE_DRYRUN=0`） | **134/134 通过** |
| `env-registry` + 架构（dependencies/fiveLayers/p0/layerReview） | **23/23 通过** |
| 全量 p5 门禁 `node scripts/run-p5.cjs` | **3324/3324 通过，0 fail / 0 skip / 0 todo**（404 文件，约 123s） |
| 架构收敛门 `node server/tomorrow/archtest/fiveLayers.mjs --target 40` | 原范围 20 ≤ 40；完整运行时 31 ≤ 56（exit 0） |
| `node scripts/run-p5.cjs --check` | 404 文件 / 3324 用例清单校验通过 |

---

## 四、诚实限制与未覆盖（必读）

1. **默认开 × 冻结测试纪律的取舍**：代码默认开，而既有推送冻结测试断言真推路径，按「冻结测试只增不改」纪律**没有改任何冻结测试**，改为在 `scripts/p5-integrity.cjs` 的测试环境统一 `PUSH_JUDGE_DRYRUN=0`（官方门禁下既有断言原样保真）。代价：**直接单跑**这些推送测试（不经 run-p5）需自己带 `PUSH_JUDGE_DRYRUN=0`，否则会走观察期。自检时发现一条直接单跑留下的测试记录写进了默认目录（`actor=demo-operator`），**已删除并清空目录**；建议后续统一测试环境或逐条报批改测试。
2. **`pipeline.wouldAttempt` 不等于真已投递**：观察期复演的只是规则闸（复验 hold/同日 dedup/已办完/延后 1h）的只读版本；**不执行 `judgeSpeakForSend`**（避免模型调用与统计副作用），也**不 claimGuardianDelivery**（不占额度、不写投递账本）。真推时还会受额度 claim 与传输失败影响。
3. **当日去重按日志文件读取**：日志损坏行计入 `seenCorrupt` 但不阻断；写失败不拦 tick，错误进入 `dryRunLog.writeErrors` 与 tick 汇总行。跨天不去重（每任务每天一条）。
4. **未伪造 9 态**：`pending/quarantined/canceled/not_run` 是运维态，J1 不产生，记录以 `unknown` 兜底。本次**没有改 `feedToDeliveryState` 冲突项**（M1 的另一子项，未动 `deliveryStates.js`）；推送路径的 4→9 归一口径在本模块内独立实现（give_brief→push/reform，与 Today `push_reform` 对齐）。
5. **未做 M2**：尚无 3 天影子数据，未算与 Today 的一致率、未做对比报表；「9 态各一条单测 / 候选接口 200」属 M1 其余验收项，本轮只交付观察期管线+开关+测试。
6. 非 Windows 平台默认目录退化为系统临时目录；`.env.example` / `docs/deployment-flags.md` 未改（新开关已在 `env-registry` 登记并受门禁强制）。
7. **风险 d（来自 DSH T1 提醒准点率实测报告 2026-12-07）**：`TOMORROW_CANDIDATE_PIPELINE_ENABLED=1`（routed）时 `pushGuardian` 里 `due=[]`，**到点判据被候选管线整体旁路**——这是既有行为，本卡**没有改**（属 M1 接线/cc 处理，改它会影响候选管线语义与其它任务）；观察期只在 tick 汇总用 `routeMode/dueChannel` 显式标注该覆盖缺口，避免 M2 把"没看到到点候选"误算成"判断层不给"。当前默认部署（候选管线默认 `0`，demo `.env.local` 无该变量）走 `legacy`，到点提醒会合并进观察（本文件 §三「到点提醒只记录不推」用例锁定）。合并方/cc 若在观察期打开 routed 模式，需先处理风险 d 再启用，否则到点提醒真实路径与影子数据都会归零。

---

## 五、提交

- 分支：`dsh/push-judge-dryrun`（基线 `b460c79`），独立提交；未改 master、未与其它会话写域重叠（新文件 + push/arch/env 登记文件）。
- 合并后请按 M1 继续：开部署 `PUSH_JUDGE_DRYRUN`（默认即开）观察 3 天 → 用 `push_dry_run` 行做与 Today 9 态的一致率报表（M2）。
