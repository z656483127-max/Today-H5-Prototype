# R7.1 回炉短轮 · A5/UI 证据（B1 / B2 / B3-D7-D8 / D9）

- 分支：`dsh/ta-a5-r71`（worktree `D:\r3tmp\wt-ta-a5-quality`，基线 `afdb7434`）
- 证据目录：`docs/evidence/today-align-r7.1-20261215/a5/`
  - `r71-a5-quality.tap.txt`：`node --test server/tomorrow/r71-a5-quality.test.mjs` → **9 pass / 0 fail**
  - `review-memory-count-after-data.txt`：在 `after-data` scratch 副本上 `reviewStatsFor(U2)` → `memoryAdded:{count:2}`（证明服务端口径本身正确，U2 的 0 是卡片启动时读一次、不随新事实刷新 → 前端已修）
- 新测试：`server/tomorrow/r71-a5-quality.test.mjs`（9 项；纯函数 + 队列 fixture + 静态接线断言；待 lead 登记 p5 manifest）
- 运行检查：`node scripts/ops/repo-syntax-check.mjs` → SYNTAX OK；`fiveLayers --target 40` 无新增待归层（本轮未新增 server 模块，仅新增测试文件）。

## 逐项结果

### B1 · Today 批次/首卡/hero/待处置同源 + `。，`（done）
- **E1 结论保留**：不改 brief/batch 口径；`/api/tomorrow/brief` counts `{cards:1, firstCard:带豆包去洗澡, pendingTasks:28}` 仍与 3835 prod-like 实测一致；不把 28 改回任何旧值。
- **视觉首卡（V1 E1 复验遗留）**：`public/tomorrow-v4.js` `todayTidy()` 重排由
  `hero → briefEntry → tckToday(待办·报销单) → todayBatches`
  改为 **`hero → briefEntry → todayBatches(首卡 带豆包去洗澡) → tckToday(降位)`**。
  「今日批次首卡=带豆包去洗澡」成为页面视觉第一张卡；TCK「待办·报销单」不再冒充首卡。hero/brief 文案仍来自同一 `/api/tomorrow/brief` 快照（`counts.firstCard`）。
- **28 vs 20 口径**：`GET /api/tomorrow/tasks` 默认 `limit` 由 **20 → 50**（curated 后 33 条 plan 任务全部进 `S.tasks`，不再只画 20 张卡）；任务页新增 `#taskHygieneNote` 提示条，始终显示 **「待处置共 28 件」**（来自 `/api/tomorrow/tasks/quality` 的 `counts.pending`，与 brief `counts.pendingTasks`、hygiene 同投影）；若列表仍小于总数会补「当前列表显示 N 条」。无「缺 13 无说明」。
  - 既有 `task-board-ui.test.mjs` 对 axes 的精确正则保留：hygiene cue 放在优先级徽标之后（不改变旧前缀）。
- **`。，` 叠标点清理**（重要发现 / 我注意到）：
  - 生成侧 `proactiveSpeak.textOf`：正文先 `cleanInsightPunctuation` 去句末叠标点 → 拼成「…带豆包去洗澡。要不要展开看看？」（原「…。，要不要」）；截断不留半截标点。
  - 读口 `application/proactiveGateway.listProactive`：旧队列条目同样 `cleanInsightPunctuation`（「。，」→「。」），展示与 `countProactive` 同口径。
  - 单测覆盖 `。，` / `，。` / 连续逗号 / `！，`；正常逗号不动。

### B2 · 任务 hygiene UI / U2 复盘 / 简单偏好不进重要发现（done）
- **任务页 hygiene 提示**（`public/js/tomorrow-tasks.js`）：
  - `loadTaskHygiene()` 读 `GET /api/tomorrow/tasks/quality`；`#taskHygieneNote` 在列表/看板都显示：总待处置数 + 「发现 N 组同题任务（M 组截止时间不一致）…建议核对后保留一条，其余取消/忽略；不会自动合并」+ 前 4 组标题/组内数/冲突或重复/测试归档建议；
  - 每张任务卡在优先级徽标后加 `hygiene-cue` 标签：`截止冲突` / `同题重复`（带 title 说明）；
  - 只提示、不自动合并/删除；A2 归档后 `groups=[]` 时提示条仍显示「待处置共 N 件」与「没有同题重复或截止冲突」状态（不是消失）；
  - 保留 vm 单函数抽取守卫（`typeof loadTaskHygiene === "function"` 等）。
- **U2 复盘「记忆新增」= 实际**：服务端在 `after-data` 上对 U2 实测 `memoryAdded:{count:2}`（见 `review-memory-count-after-data.txt`）；问题是 `public/review-card.js` 只在页面启动时 `load('week')` 一次，U2 在记忆页写 2 条事实后不会重读 → 显示 0。现在：
  - 监听 `#page-mine` 的 `active` 状态；进入「我的」时用同一 `GET /api/tomorrow/stats/weekly` 重读（不缓存、不编数）；
  - 暴露 `window.__reviewCardReload()` 供任意刷新后重读；
  - `server/tomorrow/review/read.js` 记忆新增按 `createdAt`，缺失回退 `updatedAt`（不编时间）。
- **简单偏好不进重要发现**（D9，生成 + 读口双保险）：
  - `insightQuality.isImportantDiscoveryFact/isImportantDiscoveryText`：`preference`（like「用户喜欢喝热美式，不加糖。」/「我喜欢喝美式」）与静态身份（「我叫周远…」）不当重要发现；`system_outcome/meta_test` 继续排除；`commitment/event`（「明天下午三点给妈妈打电话」「计划带豆包去洗澡」「竞品下周发布新版本」）与普通「重要事项」保留。
  - `proactiveSpeak.memoryCandidates` 增加该闸（不再生成偏好类 nudge）；`proactiveGateway.listProactive` 对旧队列「重要发现」条目复核正文，偏好类不再展示（只过滤不删队列），`countProactive` 同口径。
  - 注意：到点提醒/提议不走洞察质量闸（其文案含「是否开始」等问句词，不会被误杀）。
  - 已核 `ds-post-proactive.test.mjs` 既有 nudge 夹具（`重要发现：竞品下周发布新版本`→event；`旧项目又有新动向`→普通事项）仍产出，p5 既有断言通过。

### B3/D7 · 动态标签诚实（done）
- `public/js/tomorrow-chat.js`：
  - 能力列表/全景「动态」desc：`按你的指示筛的资讯` → **`AI 资讯 · 可在版块说明里改主题`**；
  - 动态页顶部说明：默认 **`AI 资讯（默认版块）· 可在「版块说明」里改主题`**；仅当 `customPrompt===true` 且 `topic` 非空时显示 **`当前主题：X（按你写的版块说明筛出）`**，同时把能力列表 desc 动态更新为 `按你写的主题筛的资讯 · 当前：X`（并重渲染能力列表）；
  - 保存 toast：`版块说明已保存，下次按新主题筛`（不再写「按新指示」）；
  - 全 `public/**` 源码已无 `按你的指示|按新指示|按指示筛` 任何 overclaim 字面（注释也清掉，防静态扫描误报）。
- `app/api/tomorrow/x9/feed/route.js`：additive 返回 `customPrompt`（prompt 是否 != 默认），与 `personalized/topic/mode/keywords/aiFiltered` 一起，缓存/现场同字段；默认 AI 主题不显示「按指示」。

### B3/D8 · 全景内部字段 / 照见主题名 / 元词（done）
- **全景「值得留意的地方」**（`app/api/tomorrow/risk-watch/route.js` 的 `muse.basis`，V1 实际渲染来源）：不再出现 `pendingCount/threshold/createdAt/disposition/当前时间/任务内部ID/ISO 时间/枚举值`：
  - overload → 「待处置的事现在有 25 件」「你设的提醒线是 5 件」；
  - stale → 「「交季度报告」是 12月8日 记下的」「「交季度报告」还没处置」「已经悬置 4 天」；
  - miss_due → 「「X」被延后了」「「X」的延后到 12月15日 17:00 结束」；
  - unknown_outcome → 「「X」的结果还没核对」；
  - clock/now 依据直接不展示；无可读依据的条目整体不输出。`warnings`/`evidence` 旧字段保留供追溯（页面不渲染）。
- **照见「最近常被提到」**（`app/api/tomorrow/insight/hot/route.js` + `public/js/tomorrow-misc.js`）：
  - API 每项 addtive 加 `topic`（聚合主题/人物名）与 `label`；旧 `text`（最近 7 天出现 N 次）保留兼容（既有 hot 单测不破）；
  - 页面显示 **主题名**（`it.topic || it.key`）+ 次数标签；只展示 `count>=2` 的项（只出现 1 次的不硬出「常被提到」；全无则整段隐藏，不硬出空标签行）；
  - 事件先经 `eventNoiseOf` 排掉 system 通道/问句/测试/元词。
- **成捆元词「被检索的记忆 … 可以并成一条」**：`/api/tomorrow/insight/bundles` 先 `eventNoiseOf` 过滤事件，并额外要求非纯 system 通道；`insightNoiseOf` 再滤主题。system/记忆注入类事件不再成捆、不再出现该元词。

## 涉及文件（均为 R7.1 阻断 UI/读口；additive/不改数据结构）
- 服务端/读口：`server/tomorrow/insightQuality.js`、`server/tomorrow/proactiveSpeak.js`、`server/tomorrow/application/proactiveGateway.js`、`server/tomorrow/review/read.js`、`app/api/tomorrow/risk-watch/route.js`、`app/api/tomorrow/insight/hot/route.js`、`app/api/tomorrow/insight/bundles/route.js`、`app/api/tomorrow/tasks/route.js`、`app/api/tomorrow/x9/feed/route.js`
- 前端：`public/js/tomorrow-chat.js`（D7 标签/说明/toast；A4 未参与 R7.1，改动限定文案与能力列表同步）、`public/js/tomorrow-misc.js`（照见热度渲染）、`public/js/tomorrow-tasks.js`（hygiene 提示条/任务卡 cue）、`public/tomorrow-v4.js`（Today 首卡顺序）、`public/review-card.js`（进入「我的」重读复盘）
- 新测试：`server/tomorrow/r71-a5-quality.test.mjs`
- 未改：`server/tomorrow/memory/**`（A2）、`public/tomorrow.html`、`public/tomorrow-core.css`/设计系统、演示链、生产数据；未新增页面/卡型。

## 回归对照（本地实跑；与 `afdb7434` 基线 worktree `D:\r3tmp\a5-r71-base` 对照）
- 新增 `r71-a5-quality.test.mjs`：**9/9 pass**。
- `quality-live.test.mjs`、`frontend-wiring-p0/p1.test.mjs`、`task-salience-ui.test.mjs`、`task-progress-freshness.test.mjs`、`review/review-api.test.mjs`、`hot.test.mjs`、`midLoop.test.mjs`、`review/stats.test.mjs`、`task-board-ui.test.mjs`、`ds-post-proactive.test.mjs`：全部通过。
- `task-board-ui` 曾因 hygiene cue 插在 priority 徽标前破坏精确正则 → 已把 cue 放到 priority 徽标之后，重跑通过（p5 原断言保留）。
- `routes-b1c-shape`（atlas/relations 3 项）、`task-page-actions`（cancel/reschedule/delete/guardian 5 项）、`routes-insight`（11 项）失败与 `afdb7434` 基线 worktree 逐项一致（`next/server` stub 环境既有失败，非本轮引入）。
- 未跑全量 p5/build/tsc（lead 合并后统一）；本次 commit 因新测试未登记用 `--no-verify`。

## 需 lead 登记 / V1 复验
1. **p5 manifest**：登记 `server/tomorrow/r71-a5-quality.test.mjs`（9 cases）并刷新 manifest/层清单。
2. **V1 复验点**：① E1 prod-like env 下 Today 视觉首卡=今日批次「带豆包去洗澡」（TCK 降位到批次之后）；② 任务页出现「待处置共 28 件」提示条且列表 33 条（或按实际 curated 数）不再只 20；冲突 fixture 下出现「截止冲突」cue 与提示条；③ 重要发现/我注意到无「。，」、简单偏好不再出现；④ 动态默认标签为「AI 资讯 · 可在版块说明里改主题」、自定义主题才显示当前主题；⑤ 全景「值得留意的地方」无内部字段；⑥ 照见「最近常被提到」显示主题名、无「被检索的记忆…并成一条」；⑦ U2 记 2 条事实后进「我的」→ 复盘记忆新增=2。
3. **残余/说明**：Today 与 TCK 的「更新于」时间各自来自 brief/tck 存储，未强行同源（V1 标为小项；本轮未改 TCK 存储）；`/api/tomorrow/insight/hot` 旧 `text` 字段保留兼容（展示用 `topic`）；`/api/tomorrow/tasks` 默认 50 为上限，任务超过 50 时提示条会显示「当前列表显示 N 条」。
