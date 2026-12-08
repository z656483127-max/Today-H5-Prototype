# xgap-链路2 · "差距大"结论独立交叉验证

> 时间：2026-12-05 13:2x（本地 -08:00）
> 被验报告：`C:/todaycap/audit-链路2.md`（差距大条目：§2 #7 importance、#10 判断执行主体、#13 九态投递、#14 relay；§3 drop 行；§4 no_delivery/quarantined 行；核心命题"9 态 vs 4 裁决不可等价"）
> 验证性质：**只读交叉验证**。独立路径 = `15 问全对照原文 Q7/Q8` + `judge4 verdict 的消费处（feed 过滤/映射）` + `测试断言` + `3803 运行时 feed 输出`；不沿用审计的"SPEC 行号 + 静态读码"单一路径。

## 0. 结论

| 被验结论 | 独立路径结论 |
|---|---|
| 核心命题：Today 9 态（投递轴）≠ 我们 4 verdict（呈现决策轴），不可等价 | **一致**（Q7/Q8 原文语义 + 代码 + 运行时输出形状三方吻合） |
| 4 裁决只精确覆盖 9 态中的 2 个；give_brief→pending、skip→suppressed 是错误投影；5 个 Today 状态无归属 | **一致**（测试断言 + 运行时实测值） |
| #7 importance 差距大（二元、无 selected/pendingImportant、无反向清单、deferral 不被消费） | **部分一致**（运行时确认二元/无 pendingImportant；deferral 消费未运行时复核） |
| #14 relay 差距大（无 plannedRelay/visibleMessages/投递结果） | **一致** |
| #10 判断执行主体差距大（规则 vs agent 迭代） | **未核**（审计自评"有意为之/置信中"，不在本轮指定路径） |

**对不上：0 条证据级。** 但发现 **1 处跨报告口径分歧**（同一"九态"事实：链路2 #13 判"大" vs 链路5 5.4 判"小"），见 §3。

## 1. 独立验证环境

- 仓库 HEAD `b506dbd`；运行实例 3803（PID 43368），关键运行文件与仓库字节一致（见 `xgap-链路1.md` §1）。
- 运行态：`/api/health?detail=1` → `JUDGE_IMPORTANCE_V2=false`（即 importance 走二元旧口径）、`MANAGE_BYPASS=false`。
- 用 `beta05` 登录后取 `GET /api/tomorrow/feed?view=today`（7 张卡）作为运行态样本；`beta01` 无 plan 卡（feed 0 项），仅作对照。
- 原文路径：`D:\wcheat\extract\原版机制取证\00_Today原版机制15问全对照_副本_20261130.md`（Q7 标题 L2084、Q8 标题 L2126）。

## 2. 逐条核验

### 2.1 核心命题：9 态 vs 4 裁决"不同轴、不可等价"→ 一致

**独立证据 A：15 问原文 Q7/Q8（判断语义）**
- Q7（L2084-2124）标题"整理时的关联、记忆、权重"：核心是 `importanceDeferralCount / importancePendingSince` 的**延迟记账** + 三维反馈（helpfulness/factualAccuracy/timing）+ 3/2/2 不对称档位。原文："这不是「延后」，是「延后并且记账」""到某个次数就强制插队"。→ 这是**判断/权重轴**的内容。
- Q8（L2126-2200）标题"通知方式"：`9 种投递结果`（L2135-2149）逐条给"含义/性质"：push=推送、no_delivery=不投（正常不输出）、deferred_dnd=因免打扰而延后（改时间发）、suppressed=主动抑住、pending=挂着（未定）、quarantined=有问题不让人看到、canceled=取消、not_run=没跑、unknown=异常兜底。原文："三个词对应三种「不发」的性质：时间不对 / 不应发 / 不能发"（L2154-2156）。
- 同节还给了 `plannedRelay{title,body,pushedAt}`（L2158）与"规划好的 ≠ 实际看到的"（`plannedRelay` vs `visibleMessages`，L2166-2169）→ 9 态与 relay 是**投递/中继轴**。
- 结论：Today 的 9 态是"行动/投递结果"，我们的 4 裁决是"呈现决策"，两者**不是同一坐标系**——原文语义即支持。

**独立证据 B：我们代码的 verdict 消费处**
- `server/tomorrow/judge/judge4.js:11` `VERDICTS=['keep','reform','defer','drop']`；`:100-102` `formOf`（reform→one）；`:104-105` 注释原文："词表分层（J3）：verdict ↔ L3 呈现 decision（四态）。**投递九态不在此层**（见 deliveryStates）"，映射 `{keep:give_now, reform:give_brief, defer:later, drop:skip}`。
- `server/tomorrow/application/feed.js:56` 消费处过滤条件：`eligible = items.filter(item => ['give_now','give_brief'].includes(item.decision) && !item.suppressed)`；`:57-71` 只对 eligible 做 recipe/场景变换；`:74-79` 每卡 `deliveryState: feedToDeliveryState({verdict: item.decision, suppressed: item.suppressed})`。
- `server/tomorrow/deliveryStates.js:298-309` `feedToDeliveryState`：suppressed 优先；give_now→push、give_brief→pending、later→deferred_dnd、其余 unknown —— **feed 端最多 5 个值**，`no_delivery / quarantined / canceled / not_run` 永不产生。
- `server/tomorrow/readModels/feed.js:65-78`：`routedMode=candidatePipelineEnabled()`；默认 `all = taskStore.tasks.list(...)`（即默认仍从任务表直读，不经 L1）。
- 结论：运行时代码确实把 4 裁决当"呈现决策轴"，把 9 态压缩成单值 `deliveryState`，符合"不同轴"。

**独立证据 C：运行时 feed 形状（beta05，view=today）**
- `GET /api/tomorrow/feed?view=today` 返回：items=7；
  - `decision` 分布：`give_brief×3, skip×4`；
  - `deliveryState` 分布：`pending×3, suppressed×4`；
  - `judgment.counts` 键 = `{keep,reform,defer,drop}`（4 裁决轴，**没有 9 态分布**）；
  - item 同时带 `judgment.verdict`（L3）与 `deliveryState`（L4），但顶层无 `relay/delivery/actOutcome` 字段（grep 形状确认）。
- 结论：运行态输出与"9 态 vs 4 裁决不同轴"完全吻合；"不可等价"成立。

### 2.2 映射错位：4 裁决只精确覆盖 2/9、两个错误投影 → 一致

**独立证据：测试断言（锁定的映射行为）**
- `server/tomorrow/hot.test.mjs:10-24`：断言 `feedToDeliveryState` 五映射——give_now→push、**give_brief→pending**、later→deferred_dnd、**skip→suppressed**、无 judgment→unknown；并断言 J 层口径 keep→push、reform→pending、defer→deferred_dnd、drop→suppressed。
- `server/tomorrow/judge/judge.test.mjs:489-503`：真实 Feed 测试断言 `decision='give_brief'` 时 `deliveryState='pending'`（`assert.equal(item.deliveryState,'pending')`）；`:440-451` 断言 give_now→push、later→deferred_dnd；`:462-463` 断言 suppressed→suppressed。
- `server/tomorrow/deliveryStates.test.mjs:44-67`：锁定**另一套** `mapDecisionToState`——give_brief→`push_reform`（state=push+form=reform）、skip→`no_delivery`；与 feed 实际消费的 `feedToDeliveryState` **同一语义两种落点**。
- 结合 Q8 原文语义：pending=挂着/未定、suppressed=主动抑住、no_delivery=正常不输出 → 我们把"已决定要给、只压成一句"标成 pending（语义相反），把"判断后不给/未跑/用户忽略"一律标 suppressed（语义扩大），而 Today 真正"判断后不给"的 no_delivery 不产生。
- 判定：**一致**。审计"只精确覆盖 push/deferred_dnd 2 个、另 2 个错误投影、5 个状态无归属"的结论被测试+原文共同确认。
- 运行时交叉：beta05 feed 只出现 pending/suppressed（没有一个 no_delivery/quarantined/canceled/not_run），与代码能力边界一致。

### 2.3 #7 importance 差距大 → 部分一致

- 独立路径（运行时 + 原文）：
  - `/api/health?detail=1` → `JUDGE_IMPORTANCE_V2=false` → judge4 走旧二元口径（`judge4.js:39-43`：`item.imp==='high'?'important':'not_important'`）。
  - 运行时 feed item：`judgment.importance='not_important'`；`judgment` 键为 `importance,order,engine,version,verdict,decision,form,code,group,woken,reasons,steps,params,tags`——**没有** selected/pendingImportant/importanceDeferralCount/importancePendingSince/反向清单字段。
  - Q7 原文（L2094）把 `importanceDeferralCount/PendingSince` 作为 Today 的核心记账机制之一 → 我方缺字段成立。
- 未复核项：`feedback.js` 的 deferralCount 是否被判断链消费（该静态结论仍来自审计路径），本轮未跑对应运行/测试 → **部分一致**。

### 2.4 #14 relay 差距大 → 一致

- 独立路径：运行时 feed（beta05）顶层+item 无 `plannedRelay/delivery/visibleMessages/quarantineCode` 字段；repo `app/server/lib` grep `plannedRelay|visibleMessages|quarantineCode` → **0 命中**；实际推送 payload 是固定串（`title:'Tomorrow 提醒'` + taskId，见 `xgap-链路5.md` §2.2 同证据）。
- 判定：**一致**（与审计"无 relay 层"同结论，证据路径为运行态输出形状+全仓 grep）。

### 2.5 #10 判断执行主体差距大 → 未核

- 审计自评"有意为之：红线/纯规则、零模型、零 IO"，置信度"中（Today 内部算法 D 级）"；不在本轮指定路径内，本轮不新增独立证据。
- 判定：**未核**（保留审计结论，不背书也不反驳）。

## 3. 对不上 / 分歧

1. **无证据级对不上条目。**
2. **跨报告口径分歧（需并列说明，不是证据矛盾）**：
   - `audit-链路2.md` #13 把"九态投递"判为 **大**（理由：feed 只产 5 值、两套映射矛盾、语义错位）。
   - `audit-链路5-6.md` 5.4 把"行动结果九态"判为 **小**（理由：枚举/转移表/UI 对齐；真实推送只产 sent/skipped）。
   - 独立证据显示两方各自成立：**枚举/状态机层**确实齐全（支持"小"）；**判断轴映射/生产点**确实缺失或语义错误（支持"大"）。属"评价轴不同"，建议两报告在汇总时注明分层（L4 状态机 vs L3→L4 投影），否则合订阅读会自相矛盾。
3. 审计内部小注：链路2 §4.1 判 quarantined"无落点"但 `deliveryStates.js:33,50,71` 有枚举/对账名单——审计已注明"仅枚举/不产生"，一致。

## 4. 覆盖边界

- Today 侧 9 态/重要度/relay 仍只有 SPEC/取证文档（②）来源；实机抓包不含 actOutcome（审计边界 E7 亦如此）；本报告对 Today 侧的"独立"仅限"换原文出处（15 问）"，不是实机观测。
- 未运行时验证路由/重要度算法内部（Today D 级）；未跑全仓测试套件（只读抽查断言）；未复核 #11/#12/#15/#16。
- 关键机器事实（可复核）：`/api/tomorrow/feed?view=today`（beta05）→ decisions=give_brief,give_brief,give_brief,skip,skip,skip,skip；deliveryStates=pending,pending,pending,suppressed,suppressed,suppressed,suppressed；counts={keep:0,reform:3,defer:0,drop:4}；`/api/health?detail=1` → JUDGE_IMPORTANCE_V2=false。
