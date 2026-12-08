# xgap-链路1 · "差距大"结论独立交叉验证

> 时间：2026-12-05 13:2x（本地 -08:00）
> 被验报告：`C:/todaycap/audit-链路1.md`（§2 差距大条目 #2/#3/#4/#8/#9；§5 汇总"大"行）
> 验证性质：**只读交叉验证**。每一条换一条独立证据路径（优先运行态/数据库/测试断言，避免沿用审计的 SPEC 行号+静态读码单一路径）。
> 本次唯一写入：本报告（及 `xgap-链路2.md`、`xgap-链路5.md`）。

## 0. 结论（先给裁定）

| # | 审计"差距大"条目 | 独立路径结论 |
|---|---|---|
| #2 | 无 sourceRuns 采集运行台账 | **一致**（高） |
| #3 | 采集触发/入口默认关、无调度、无写入口 | **一致**（高）；且"采集实际不跑"从"代码推断"升级为"运行时可判定事实" |
| #4 | 23 字段仅约 9/23 有落点 | **一致**（高） |
| #8 | 无"服务端权威+本地镜像"分层 | **部分一致**（运行态证实 SQLite/JSON 混合；未做浏览器镜像取证） |
| #9 | 无多用户 IndexedDB 本地镜像 | **部分一致**（全仓 grep 0 命中；未做浏览器存储取证） |

**对不上：0 条。** 另有 1 处口径需澄清（"status 全 0"不等于"没有数据"——本次用差分排除了这个歧义，见 §2.2）。今日源 `7 源（Today）vs 14 源（我们）`中，14 源已运行态复核；Today 的 7 源仍是 SPEC 单一来源，截图不可见、本轮未独立复核。

## 1. 独立验证环境与只读边界

- 仓库 `C:\Users\Administrator\Desktop\Today-H5-Prototype`，HEAD `b506dbd`（2026-12-05 13:12 -0800）。
- 运行实例：看 `0.0.0.0:3803`，进程 PID 43368，入口 `D:\chatgpt today验证路径\demo-acceptance\server-3803.js`。
  - 入口文件与仓库**字节一致**：SHA256 `8762F9B6089D4A48B3FB96A3A2BF6766651882205CB612417ECC61FEA8986E2A`（两侧同值）。
  - 关键模块运行版=仓库版：`h5Sources.js` `DA18DA47…`、`deliveryStates.js` `8961A57D…`、`pushGuardian.js` `2149C68A…`（两侧同值）。
- 运行实例数据目录 = `C:\todaycap\view-data`：`app.sqlite-shm` 在 13:24 仍被读写，且 `/api/health` 报 `tables: 48`，与该目录 sqlite 的 48 张表精确吻合（demo-acceptance\data 侧 shm 停在 05:12，不是活库）。
- 运行实例 authn 已开（无会话 `GET /api/tomorrow/collect/status` → 401 `authn.unauthorized`）；`/api/health?detail=1` 显示 `MANAGE_BYPASS=false`、`JUDGE_IMPORTANCE_V2=false`、`schedulerEnabled=true`。
- **副作用声明（重要）**：为取运行态数据，用 `beta01`、`beta05` 登录了该实例（`C:\todaycap\view-authn\authn.sqlite` 因此各新增 1 条 session 记录，行为等价于正常登录）；未改任何代码、配置或业务数据。
- **运行时 env 不能从 `.env.local` 推断**：启动日志显示 `GUARDIAN_TOKEN 已配`，而 `.env.local` 未含该键 → 说明实例由额外 env 启动。因此本轮不拿文件默认值当证据，改用**行为差分**（§2.2 d）。

## 2. 逐条核验

### 2.1 #2 sourceRuns 采集运行台账（审计判"大"）→ 一致

- 审计原证据：`h5Sources.js` 仅返回 `{status,itemCountToday,lastCollectedAt}`；46 个 migration 无 source-run 表。
- 本次独立路径：**运行时数据库 schema**（`C:\todaycap\view-data\app.sqlite`，48 表）。
  - 48 表清单中无 source-run/sourceRuns/collect_run 类表；`runs` 是执行 run（agent 执行）不是采集 run；`tomorrow_guardian_dispatches` 是推送台账不是采集台账。
  - 46 个 migration 文件名/内容 grep `source_run|sourceRuns|collect_run` → 0 命中（`043_event_candidate_sources.sql` 是候选来源冻结，不是源任务运行）。
  - `tomorrow_events` 18 列、`tomorrow_admission_candidates` 6 列，均无 taskId/traceId/iterations/toolCalls/candidatesFound/outcomeSummary 任何一项。
- 判定：**一致**（独立路径=DB schema，与审计的代码路径不重合）。

### 2.2 #3 采集触发与入口（审计判"大"）→ 一致，"采集实际不跑"成立

四条独立证据链：

**(a) 入口调度（运行文件，非审计引用的 h5Sources.js 行号）**
- `server-3803.js` 全文 grep `collect` → **0 命中**。文件内定时器只有：
  - 推送守护 300s `POST /api/tomorrow/push/tick`（`:107-121`）；
  - nightly 占位（`:124-152`，端点不存在则跳过）；
  - 早晚简报 `briefJobs`（`:158-176`，仅 `MANAGE_BYPASS=1` 或 `BRIEF_JOBS=1` 才启动，运行态 `MANAGE_BYPASS=false`）；
  - routines / taskReaper（`:184-230`，同条件，运行态关）。
  - 另有 `lib/scheduler.js:152-196` 的 60s 调度器——启动日志确证它在跑（`[scheduler] started (interval 60s)`），但其 `tick()` 只生成 legacy 简报批次（`generateBatch`），**不采集**。
- 结论：运行实例**没有任何采集定时器**。

**(b) HTTP 写入口**
- `app/api/tomorrow/collect/` 下只有 3 个 route：`sources`、`status`、`health-mock`，**全部只导出 GET**（无 POST/PUT）。
- `runCollectTypes`（类型化采集入口）全仓 grep：只有定义（`server/tomorrow/collect/index.js:75-85`）与测试引用，**生产调用点 0**。

**(c) 运行时实际源状态（curl 3803，带会话）**
- `GET /api/tomorrow/collect/status` → `{"object":"collect-status","dayKey":"2026-12-06","todayTotal":0,"activeSources":9,"reservedSources":5,"distribution":[], "sources":[...]}`；14 个源**全部** `itemCount:0`、`lastCollectedAt:null`（beta01、beta05 两个账号同）。
  - 响应中**没有** `enabled`/`limitation` 字段（与审计一致）。
- `GET /api/tomorrow/collect/sources` → `total:14, h5:8, mock:1, reserved:5`（14 源运行态复核成立；Today 侧 7 源仍属 SPEC，见 §3）。

**(d) 行为差分（本轮关键新增证据，排除"没有数据"的解释）**
- 把 `view-data` 复制到临时目录，用 **仓库同一模块** 跑 `probeH5Sources`：
  - `env={}` → `{enabled:false}`（开关关时的返回形状）；
  - `env={COLLECT_TYPES:'1'}` → `beta05 todayTotal=1（memory=1）`、`beta01 todayTotal=1（task=1）`。
- 但真实 3803 对**同两个账号**返回 `todayTotal=0` → 运行实例的 `COLLECT_TYPES` **确实不等于 '1'**。
- 也就是说：采集链在运行实例里既无调度、无写入口，连唯一的按需探针也是关闭态。**"采集实际不跑"成立。**

**(e) 旁证：候选管线开关也关**
- 带会话 `GET /api/tomorrow/candidates` → **404 `authn.route_unavailable`**。该 404 只在中门闸条件 `TOMORROW_CANDIDATE_PIPELINE_ENABLED !== '1'` 且路径不在白名单时出现（`middleware.js:93-108`）→ 候选管线运行时关闭被独立证实。

### 2.3 #4 23 字段候选（审计判"大"，仅 9/23）→ 一致

- 本次独立路径：**运行时库列清单**（不看作代码）。
  - `tomorrow_events`（18 列）：`event_id, actor, identity_key, channel, occurred_at, recorded_at, text, tags_json, depth, supersedes, deleted_at, delete_reason, revision, observation_count, evidence_count, unique_count, fresh_until, hashes_json`。
  - `tomorrow_admission_candidates`（6 列）：`id, actor, source_json, fact, evidences_json, fresh_until`。
  - `tomorrow_candidate_routes`（11 列）：`actor, source_kind, source_id, candidate_id, lane, reason_code, payload_hash, target_type, target_id, hints_json, created_at`。
- 对照 23 字段：`trace_id / source_task_id / pipeline_version / source_set / source_definition_version / watermark_compatibility_key / merge_target / created_in_window / importance_deferral_count / importance_pending_since / decision_task_ids / feedback* / phase` 等在库中**均无列**；`confidence` 也无列。
- 判定：**一致**（与审计"≈8-9/23"同口径；审计的字段映射结论被数据库层复核）。

### 2.4 #8 入库架构（审计判"大"）→ 部分一致

- 本次独立路径：**运行时数据目录** = 24 个 JSON + 1 个 sqlite（+wal/shm）。
  - `app.sqlite` 856KB（任务/事件/推送等）+ `messages.json` 235KB、`x9feed.json`、`proactive-queue.json`、`extract-pending.json` 等并存 → "SQLite 与 JSON 文件混合存储"在运行态成立。
  - 审计"无服务端权威+本地镜像分层"的另一半需要浏览器 IndexedDB/多端取证，本轮未做 → **部分一致**。
- 判定：部分（方向一致，证据只覆盖"混合存储"这一半）。

### 2.5 #9 多用户本地镜像（审计判"大"）→ 部分一致

- 本次独立路径：仓库 `app/server/lib/public` 全量 grep `indexedDB|indexed_db` → **0 命中**；运行数据目录也无浏览器侧存储。
- 未做浏览器运行时存储取证（未在/不能用浏览器 profile 验证 IndexedDB 库数量）→ **部分一致**（静态方向一致，未升级为运行态）。
- 判定：部分。

## 3. 对不上 / 需澄清的口径

1. **无证据级对不上条目。**
2. 审计 §0 表述"默认部署下基本不可见（status 全部计数为 0）"——运行态确实全 0，但"0"本身不能区分"未启用/无数据"；本轮差分证明**是开关关闭**（开关打开同数据会出非 0）。结论保留，建议把差分证据补进审计。
3. **7 源 vs 14 源**：14 已运行态复核（total=14）；Today 的 7 源只有 SPEC 来源，实机截图只可见"连接应用/连接设备"入口，不可见后端 7 源。属"未独立复核"，不是对不上。

## 4. 覆盖边界（诚实声明）

- 本轮只复核 #2/#3/#4/#8/#9 五个"大"项；未复核 #1/#5/#6/#7/#10/#11（非大项/非指定路径）。
- Today 侧内部算法与数据（D 级）依旧不可观测；本报告只证明"我们侧运行态没跑采集"，不推论 Today 内部如何。
- 运行时 env 存在 `.env.local` 之外的值（GUARDIAN_TOKEN），因此所有"开关状态"判定都用行为差分，而非文件默认值。
- 关键机器事实（可复核）：
  - `server-3803.js` SHA256 `8762F9B6…`；`h5Sources.js` `DA18DA47…`；`REA_HEAD=b506dbd`。
  - `/api/tomorrow/collect/status`（beta01/beta05）：`todayTotal=0`，14 源 `itemCount=0/lastCollectedAt=null`，无 `enabled` 字段。
  - `/api/tomorrow/candidates`（带会话）：404 `authn.route_unavailable`。
  - 差分：`COLLECT_TYPES='1'` 时 beta05=1（memory）、beta01=1（task）；`env={}` 时 `{enabled:false}`。
