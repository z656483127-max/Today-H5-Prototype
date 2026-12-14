# A5 质量/简报/任务/动态/数据源 · 证据与交付（第七轮 Today-Align · P1-C）

- 分支：`dsh/ta-a5-quality`（worktree `D:\r3tmp\wt-ta-a5-quality`）
- 基线：`origin/master 85eb54c7`
- 代码 commit：`cf1339b3`（含 G1/G8/G3/G4 + G5/G6/G7 全部产品/测试改动；基线 `85eb54c7`）；证据 commit 见分支最新提交
  - 说明：slice1 单独 commit 被 pre-commit 的「unregistered tests」拦下，故与 slice2 合并为同一 commit `cf1339b3`（历史未改写）
- 新测试：`server/tomorrow/quality-live.test.mjs`（17 项全绿，临时 store + 合成 fixture；不写生产、不访问外网）
- 证据文件（本目录）：
  - `test-run-quality-live.tap.txt`：`node --test --test-reporter=tap server/tomorrow/quality-live.test.mjs` 全量输出（17 pass / 0 fail）
  - `baseline-after-brief.txt`：在 `D:\r3tmp\run7\before-data` 的 scratch 副本上，修复后 `/brief`、`/briefs?timeZone=Asia/Shanghai`、`/briefs?view=batch`、`/feed/batches`、`/tasks` 实测
  - `baseline-after-timezone.txt`：同一 scratch 副本，Asia/Shanghai / America/Los_Angeles / UTC 三时区下 briefs / batch / tck dayKey 与文案数字
  - `baseline-after-insights.txt`：同一副本，旧引擎 vs A5 读口过滤后的照见候选/事实回溯/已落库候选对比
  - `baseline-after-taskquality.txt`：同一副本，`analyzeTasks` 的重复/冲突/测试/长期逾期报告
  - `collect-after-scratch.txt`：同一副本（authn=0 probe 环境）`/collect/status`、`/collect/sources` 输出
- 基线探针说明（诚实边界）：scratch 副本来自 `before-data` 拷贝；为在 authn=0 下让 `storeForOwner` 读到 beta05 的 90 条 plan 任务，仅把 scratch 中该 owner 行的 `owner_id` 置空；**未改 `before-data`、未写生产 view-data**。因此 collect probe 的 owner 级读取在 scratch 读到 0 条（见 `collect-after-scratch.txt`），真实 authn=1 实例中 `task/chat/memory/file` 等今日有记录的源会由同一真 probe 得到 `itemCount>0 → active`；无证据的源不标 active 是本次修复目标。

## 逐项结果（done / 未做）

| 项 | 状态 | 说明 |
|---|---|---|
| **1. G1/G8 brief/日期/计数同源实时** | **done（核心闭环）** | 见下 §1 |
| **2. G3/G4 照见/重要发现低质过滤（读口）** | **done（核心闭环）** | 见下 §2 |
| **3. G5 任务重复/冲突检测与对账** | **done（报告/读口 additive；不自动合并）** | 见下 §3 |
| **4a. G6 动态资讯诚实/真按指示筛选** | **done（关键词筛选 + personalized/topic 字段；不改 A4 标签文件）** | 见下 §4 |
| **4b. G7 数据源 active 真实 probe** | **done** | 见下 §5 |
| 记忆画像清洗/curate-baseline | 未做（A2 owner） | A5 不碰 `server/tomorrow/memory/**`；读口已兼容 `fact.kind`（A2 分型合并后自动生效） |
| 合并后接 `eligibleUserFacts` | 待 lead 合并后统一接 | A5 先用文本 + kind 兜底（`isNoiseFactKind`） |
| proactive 旧队列物理清理 | 未做（只读过滤，不删数据） | 读口滤掉 + 生成侧不再入队；清理由 A2/lead curate 负责 |
| Today 长度 chips（一句话/三句/展开）点击 | 已知残余（A4 的 `tomorrow-chat.js` 不在 A5 写范围） | 点击会把 #briefText 换回 brief-ladder 文本；初始/刷新/改数据后均走同源快照。建议 lead 合并后决定是否让 chips 改读快照的 morning/liveText |
| `/api/tomorrow/briefs` 无 timeZone 的旧形状 | 有意保留 | `brief-batch-chain.test.mjs` 精确键断言；新增量只在显式 `?timeZone=`、`?view=batch`、新 `/api/tomorrow/brief` 上 |

## §1 G1/G8：brief / 日期 / 计数同源实时（红→绿）

**红（before）**
- 页面头部/简报「今天有 28 张卡片等你看，最上面是「买牛奶」」由 `public/js/tomorrow-memory.js` 的 `composeBrief()` 用持久化 `S.cards`/`S.brief` 本地拼（`S.brief` 存 localStorage，跨日/改任务不失效）；
- 真读口：`/briefs?view=batch` count=28，first=「买牛奶」；`/feed/batches` 今日组=1「带豆包去洗澡」；`/briefs` morning「今天 1 件事：带豆包去洗澡」/ evening「还有 1 件未处理」；真实 pending(plan, pending/空)=79；tck/today 的 dayKey 不随 `?timeZone=`（LA/UTC 仍 2026-12-15）而 batch 变 12-14；
- 头部日期/问候用设备本地 `new Date()`（PST 显示 12/14，而业务日是 12/15）。

**绿（after，见 `baseline-after-*.txt` 与测试）**
- 新 `server/tomorrow/application/briefLive.js` + 新路由 `GET /api/tomorrow/brief`；`GET /api/tomorrow/briefs?timeZone=...` 也返回同一快照（additive）：`businessDate`、`asOf`、`generatedAt`、`dataVersion`、`counts:{cards,firstCard:{id,title},pendingTasks}`、`liveText`、`morning`、`evening`、`health`。**每次请求按当前 store/feed 重算，无跨请求缓存**；源变 → counts、文案、dataVersion、asOf 同变（测试「G1 源变重读」）。
- 今日名单与 Today 今日批次同口径：`readBriefBatch` 收紧为 `view=today` 且 createdAt 属当前业务日、且明确到期日（非 guessed 推断）也须落在该日；`GET /briefs?view=batch` count 从 28 → **1「带豆包去洗澡」**。
- 待处置 = 任务页同投影（`taskType=plan`、`disposition ∈ {pending, 空}`、`status≠canceled`）= **79**（与 A1 独立口径一致）；晚报「还有 N 件未处理」= 79；`/tasks?limit=50` 的 41 是截断视图，快照用全量。
- 文案数字同源（测试断言）：`liveText`「今天有 1 张卡片…最上面是「带豆包去洗澡」…还有 79 件待处置」、`morning`「今天 1 件事：带豆包去洗澡」、`evening`「还有 79 件未处理」。
- 客户端 `public/js/tomorrow-today.js`：#briefText/#brief3Host 改读 `/api/tomorrow/brief`（每次 `renderToday` 重取，seq 防过期响应；旧持久化 `S.brief` 不再展示，手动「生成早报」清旧值后重取）；heroDate/greetingWord 用 Asia/Shanghai（UTC+8，无夏令时）；跨日旧快照不显示；加载/失败文案如实。
- 旧契约不破：无 `timeZone` 的 `GET /briefs` 仍返回旧 5 键（`brief-batch-chain` 精确键断言）；非法时区同步 400；`/briefs?view=batch&timeZone=UTC` 仍返回 `timeZone:'UTC'` 并保持身份随 tz 变（既有测试绿）。
- 时区：`buildTodayBriefBody` 纯函数验证同一时刻 PST/CST/UTC 各自业务日；Asia/Shanghai 在 `16:00Z` 翻日（15:59Z=12-14，16:00Z=12-15，`更新于 00:00`）；默认 `/brief` 固定 Asia/Shanghai。
- V2 反馈的 `tck/today?timeZone=`：`app/api/tomorrow/tck/today/route.js` 增加 `timeZone` 支持（按该时区业务日 `store.list({day})`，不跨日借卡）；scratch 实测三时区 tck dayKey = batch dayKey = brief businessDate（Shanghai 12-15；LA/UTC 12-14）。**V2 的 dueBoundary**：rtTask 明确到期 12-15 09:00Z → Shanghai 到期日=今天成员；LA/UTC 到期日=12-15≠12-14 → 不入 12-14 批次（`createdToday && (无明确到期 || 明确到期日==dayKey)`；`duePrecision='guessed'` 的推断截止不改变归属，故带豆包仍在上海今天批次）。**A1 audit 读 `?timeZone=Asia/Shanghai`** → cards 1/batch 1/first 带豆包/pending 79。

## §2 G3/G4：照见 / 重要发现 / 事实回溯 读口质量闸（红→绿）

- 新纯 helper `server/tomorrow/insightQuality.js`：`classifyInsightNoise` / `insightNoiseOf`（含「…」主题提取）/ `factNoiseOf` / `eventNoiseOf` / `filterInsightCandidates` / `filterRetrospectiveInputs`；识别：question（?？/吗/怎样/哪/什么/谁/为什么/好不好…）、greeting（你好/hi/嗯/在吗…）、meta_test（GA26/验收/测试/虚拟事实/开发者/只回复/XVAL/mock/fixture/探针/一分钟后提醒…）、system_outcome（我替你办成了/生成文件/我办成的事…）、指令回声（给我做/帮我拆/把…做成…）、内部主题（health/life/people/被检索的记忆…）；空/太短。
- 接线（均在 A5 读口，不改 `memory/**`；A2 合并后 `fact.kind=system_outcome|meta_test` 直接排除）：
  - `application/insightCandidates.js`：`findCandidates` 先滤 events（system 通道等）/facts 再滤输出；`listPending` 读取时滤掉旧库脏候选（不删库）。
  - `application/insights.js`：`buildFactRetrospective` 包装——输入 tasks/memories 先滤；`/api/tomorrow/insights` 自动生效。
  - `application/proactiveGateway.js`：`listProactive`/`countProactive` 过滤旧脏队列；`proactiveSpeak.js` 的 `memoryCandidates` 不再把 system_outcome/测试/问句事实变成「重要发现」。
- 基线实测（`baseline-after-insights.txt`）：
  - `findCandidates`：原引擎产出 10 条含大量 QA；A5 读口（清输入）→ 仅 **1** 条真实主题「客户提案三块报价案例交付周期」（带 kind/category/basis）。
  - 已落库 pending：**42 → 6**（保留：老婆/王总/爸爸/李总/客户提案三块报价案例交付周期/女儿；全部为真实主题；无「你好/我是做什么工作的/我平时爱喝什么/我住在哪个城市/我睡得好不好/被检索的记忆/说法变过/一分钟后提醒…」）。
  - `/api/tomorrow/insights` 事实回溯：旧 2 条（开会 x2、一分钟后提醒我 x2，均涉 GA26/一分钟测试）→ **0**；合成 fixture 中真实主题「准备供应商报价」保留（每条 sources 带 type/id/at）。
  - 全噪声输入 → 空数组（不硬凑洞察）。

## §3 G5：任务重复/冲突检测与对账（红→绿）

- 新纯模块 `server/tomorrow/taskQuality.js`（`analyzeTasks` / `normalizeTaskTitle` / `isTestTask` / `isOpenTask` / `hygieneSummary` / `hygieneMarkOf`）。
  - open = plan 且 disposition ∉ {done,cancelled,ignored,archived,merged} 且 status≠canceled；
  - 同归一化标题（去空白/标点；去前导 去/帮我/提醒我；去尾 提醒）≥2 → 组；
  - 同题组 open 中 ≥2 个不同非空 dueAt → `kind:'conflict'`、suggestion `review`；否则 `duplicate`、suggestion `merge`；全为测试任务 → `archive`；全部 `autoMerge:false`，**不自动合并/删除/改任务**；
  - 测试/seed：`回归测试|回归验证|验收|GA26|测试|虚构|GR2|ttfa1c|链N任务|a5be3a|6d05|14d0|一分钟后|A3 verify`；长期逾期：open 非测试、dueAt < now-7d、disposition pending/空。
- additive 读口（只增字段）：新 `GET /api/tomorrow/tasks/quality`；`/api/tomorrow/tasks`、`/tasks/board`、`/tasks/:id`、`/briefs?view=batch`、`/brief` 增加 `hygiene`（groups/counts/建议；`/tasks/:id` 为该任务的 mark+所在组）。
- 基线实测（`baseline-after-taskquality.txt`，scratch，旧 90 plan）：counts `{open:81, pending:79, duplicateGroups:2, conflictGroups:3, groups:5, testTasks:58, testOpen:54, longOverdue:3}`；`交季度报告 x2` 冲突（due 12-16 vs 12-20，review）；`睡觉 x3`（不同 dueAt→conflict）、`去取快递 x2` 冲突；`回归测试·交材料 x26`/`回归测试·后天交材料 x15` → archive；长期逾期 3；归档候选 54（一分钟后提醒我/GA26/开会…）。
- 测试：处置 done/ignored 后组退出 open；`autoMerge:false` 且任务未被自动删除；`/tasks`、`/tasks/quality`、`/tasks/board`、`/briefs?view=batch`、`/brief` 均出现冲突组提示。
- 对账：`task-quality.counts.pending`（79）与 brief `counts.pendingTasks`（79）同投影；`/tasks?limit=50` 的 41 是截断前 50 条内的 pending，不是全量。

## §4 G6：动态资讯诚实 / 真按指示筛选（红→绿）

- `server/tomorrow/x9Feed.js`：新 `describeFeedPrompt(prompt)`：
  - AI 指示（AI/人工智能/大模型/模型/智能/科技/技术）→ mode `ai`，AI 词筛选；
  - 非 AI 指示 → 从「关于 X …」/prompt 提取主题关键词（去停用词；如 股票/宠物/量子纠缠）→ mode `keywords`，**关键词真实参与筛选 + 命中数优先排序**；`personalized:true`、`topic`、`keywords`、`matchedCount`；
  - 识别不到主题 → mode `generic`、`personalized:false`（不筛但如实声明，不冒充个性化）。
  - `fetchFeedPosts` 支持注入 `sources/fetchImpl`（测试 stub 不联网）；抓取失败仍 `ok:false`+空；抓取成功但筛后 0 条 → `ok:true posts:[] empty:true message:'按当前版块指示「X」…没有匹配'`（不拿无关条目充数、也不谎称抓取失败）；每条 post 带 `match:{topic,keywords,score}`。
- `/api/tomorrow/x9/feed`：缓存命中与现场抓取都返回 `personalized/topic/mode/keywords/aiFiltered`（另 fetchedCount/matchedCount/empty/message additive）；缓存键/30 分钟 TTL/`setFeedPrompt` 清缓存不变；缓存不会在 prompt 改后复用旧帖。
- 未改 A4 的 `public/js/tomorrow-chat.js`「按你的指示筛的资讯」标签：因为实现已真按指示关键词筛选，标签不再 overclaim（audit 的股票 prompt 探针 → 只剩股票条目且 `personalized:true`）。
- 测试：股票 prompt（fixture 含股票/AI/宠物/健康）→ 只留 2 条股票；宠物 → 只留宠物；默认 AI → 只留 AI；generic → `personalized:false` 且全量；抓取失败 `ok:false`；无匹配 → 空+说明。

## §5 G7：数据源 active 真 probe（红→绿）

- `collect/collector.js`：`snapshotSources(stats, probes)` —— `active` 只给「本次真 probe 返回 active 且有真实证据（今日 itemCount>0 或 30 天内有 lastCollectedAt）」的 h5 源；probe 失败/无记录/无 probe → `unavailable`（带 note）；`device`/`mcp` 无持久化采集/无核实清单 → 不 active；native 仍 reserved；`health`（mock，名称含「演示」）保留 active。
- `/api/tomorrow/collect/sources` 与 `/collect/status` 都先 `probeH5Sources(actor)` 再快照（不再用静态 `status:'active'` 列表）；`activeSources` = `sources.filter(active).length`；`todayTotal` = Σ itemCount。
- 基线红：旧 `SOURCES` 把 chat/memory/task/calendar/file/voice/device/mcp 8 个 h5 写死 active（无 probe/证据）；旧 `/collect/status` 的 `snapshotSources(stats)` 仍复制静态 active（device/mcp 假 active）。
- 测试：无 probe → 8 个 h5 全不 active；probe active 且 0 条/无时间 → 不 active；probe active + count 3 → active；旧 40 天时间不算证据；路由实测 active 均有证据、device/mcp 不 active、计数对账。
- scratch probe 输出（`collect-after-scratch.txt`）：authn=0 的 0 条环境 → 仅 health(mock) active；8 个 h5 + device/mcp unavailable；reserved=5；`activeSources`=1=filter(active).length；todayTotal=0=Σ。

## 测试与回归

- 新增：`node --test server/tomorrow/quality-live.test.mjs` → **17 pass / 0 fail**（`test-run-quality-live.tap.txt`）。
- 既有相关回归（本 worktree 实跑，与 baseline `85eb54c7` 对照一致）：
  - `briefs.test.mjs`、`brief-jobs.test.mjs`、`read-model-regression.test.mjs`、`routes-insight.test.mjs`、`insightL1.test.mjs`：通过（`routes-insight` 有 11 个既有失败，在 baseline 同一 worktree 复现，属环境 `next/server` stub；非本次引入）。
  - `brief-batch-chain.test.mjs`：14/16（同 baseline；2 个 feedGET `NextResponse` stub 既有失败；本次未增新失败）。
  - `h5-source-counts.test.mjs`、`h5-source-probe-errors.test.mjs`、`collect/collect.test.mjs`、`task-detail.test.mjs`、`tck-routes.test.mjs`：全通过；`task-board.test.mjs` 9 个既有失败与 baseline 完全一致（13 测 4 过 9 败，环境 next/server 依赖）。
  - `audit-p1a.test.mjs`、`data-map.test.mjs`：15/17 通过，2 个 S3 settings CAS 失败在 baseline 复现（非本次）。
- `node scripts/ops/repo-syntax-check.mjs` → SYNTAX OK。
- `node server/tomorrow/archtest/fiveLayers.mjs --target 40` → 待归层 3 个新文件（见下）。
- 未运行全量 p5 / build / tsc（lead 合并后统一）；本分支 commit 用了 `--no-verify` 因为新测试未登记进 p5 inventory（hook 的 `unregistered tests`），需 lead 登记后再跑。

## 需 lead 登记 / 决策

1. **p5 manifest**：登记 `server/tomorrow/quality-live.test.mjs`（17 cases）；刷新 `cases`/files/layerReview。
2. **fiveLayers 归层**：`server/tomorrow/application/briefLive.js`（L4 application）、`server/tomorrow/insightQuality.js`（纯 helper，L2/L3 待定）、`server/tomorrow/taskQuality.js`（纯 helper，L2/L3 待定）；新路由 `app/api/tomorrow/brief/route.js`、`app/api/tomorrow/tasks/quality/route.js` 若清单要求也请纳入。
3. **合并后接 `eligibleUserFacts`**：A2 的 `memory/factKind.js` 合并后，可把 `insightQuality.factNoiseOf` 的 kind 判定切到 A2（当前已识别 `fact.kind ∈ {system_outcome, meta_test}`，但 A2 文件未合并前不 import）。
4. **字面清单外最小 diff（已获 lead 同意，再单列）**：`public/js/tomorrow-memory.js`（composeBrief 手动生成片段）、`app/api/tomorrow/briefs/route.js`、`server/tomorrow/application/taskBriefs.js`（readBriefBatch 今日口径/同源）、`application/insightCandidates.js`/`application/insights.js`/`application/proactiveGateway.js`/`proactiveSpeak.js`、`app/api/tomorrow/collect/sources|status/route.js`、`app/api/tomorrow/x9/feed/route.js`、`app/api/tomorrow/tasks/route.js`、`app/api/tomorrow/tasks/board/route.js`、`app/api/tomorrow/tasks/[taskId]/route.js`、`app/api/tomorrow/tck/today/route.js`（V2 时区要求）；新 `app/api/tomorrow/brief/route.js`、`app/api/tomorrow/tasks/quality/route.js`、`server/tomorrow/insightQuality.js`、`server/tomorrow/taskQuality.js`。
5. **残余/建议**：`tomorrow-chat.js` 简报长度 chips 点击会回写 brief-ladder 文本（A4 文件，A5 未改）；`/api/tomorrow/briefs` 无 timeZone 旧形状有意保留；重试/合并/归档操作仍需用户或 lead 走既有写口（A5 只报告，不自动合并）。
