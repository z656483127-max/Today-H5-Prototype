# DSH P0 证据包（2026-12-17）

> 交付方：DSH。审阅方：GPT / operator。
> 分支：`phase0-1-stability`，代码证据截至提交 `5cbec7f8`；本包文档随后更新，最新 HEAD 以 git 为准。
> `origin/master = 873770db`。本分支**未合 master、未部署、未动生产数据**。
> 旧文档里的阶段/计数是历史时点；当前以 git SHA、测试与本包为准。

## 0. 结论与复跑入口

本分支已为 GPT 提出的 P0 执行可靠性清单补齐真实文件/真实进程级证据；生产代码只改 SQLite 多进程冷启动：争锁修复（`d6b6eac2`）与共享总预算（`97a2157e`）。

当前验证（本地 Windows / Node v24.14.0，2026-12-17）：

| 检查 | 结果 |
|---|---|
| 全量 P5（`npm run test:p5` / commit hook） | **5325 cases / 5324 pass / 0 fail / 1 skip**；known baseline 0 |
| `node scripts/run-p5.cjs --check` | **626 files / 5325 cases / 632 patterns** |
| `node scripts/run-p5.cjs --archtest` | **20/20** |
| `node --test server/tomorrow/execution/calendarKernel-process-crash.test.mjs` | **8/8** |
| `node --test server/store/sqlite-coldstart-concurrency.test.mjs` | **5/5** |
| `node --test server/store/sqlite-migration-copy-drill.test.mjs` | **12/12** |
| 新执行测试 + `calendarKernel.test.mjs` + `operationLedger.test.mjs` | **82/82** |

复跑（在 `D:\todaycap\wt-muse2`）：

```powershell
git rev-parse --short HEAD
node --test server/tomorrow/execution/calendarKernel-process-crash.test.mjs
node --test server/store/sqlite-coldstart-concurrency.test.mjs
node --test server/store/sqlite-migration-copy-drill.test.mjs
node --test server/tomorrow/execution/calendarKernel.test.mjs server/tomorrow/execution/operationLedger.test.mjs server/tomorrow/execution/calendarKernel-process-crash.test.mjs
node scripts/run-p5.cjs --check
node scripts/run-p5.cjs --archtest
npm run test:p5
```

## 1. 060 原子 effect 的事务边界（P0-1）

结论口径：

- `beginOperation` 先把唯一账本记录写成 `pending`（独立事务），再进入业务写。
- **业务写入与 effect 在同一个 SQLite 写事务内**：`eventStore.insertScheduleEvent / updateScheduleEvent / softDeleteScheduleEvent` 用 `BEGIN IMMEDIATE` 包住业务语句；业务行在同一语句里写 `operation_id` / `operation_action`；060 的 `AFTER INSERT` / `AFTER UPDATE OF operation_id` 触发器在同一事务里 `INSERT OR IGNORE` 进 `tomorrow_calendar_operation_effects`；`ensureOperationEffect` 只是同事务兜底。
- 事务提交 → 业务行与 effect 一起存在；回滚或进程被强杀 → 两者一起不存在。
- 账本 `completeOperation(succeeded)` 是**之后的另一个事务**。若在业务提交后、账本完成前崩溃：账本仍为 `pending`，业务行和 effect 已提交；之后由 `getCalendarOperation`（TTL 到期转 `unknown`）+ `reconcileCalendarOperation` 用 effect 核实，不能靠账本状态猜。
- legacy 不传 operation 的写不写 provenance、不产生 effect。

代码阅读入口：

- `server/data/migrations/060_operation_effects.sql`（两表两触发器）
- `server/tomorrow/calendar/eventStore.js`（`withTx`、`ensureOperationEffect`、三个写入口）
- `server/tomorrow/execution/calendarKernel.js`（`readAndVerifyEffect`、`completeUnknown`、`reconcileCalendarOperation`）

## 2. 真实子进程强制退出后的恢复（P0-2）

证据文件：`server/tomorrow/execution/calendarKernel-process-crash.test.mjs` 场景 1–5；提交 `611370d8`（5 个真实强杀场景）。

实现方式：真实子进程 + 真实临时 SQLite（WAL、058–061 迁移、两个 060 触发器、真实 eventStore/kernel/ledger）+ `child.kill('SIGKILL')`（Windows 实测 signal=SIGKILL；Linux 等 exit code）；强杀后父进程用新连接读 DB。

| 场景 | 强杀点 | 强杀后 DB | 后续 get/reconcile |
|---|---|---|---|
| 1 未提交事务 | `BEGIN IMMEDIATE` 裸 INSERT 后、COMMIT 前；同连接已看到 060 触发器生成 effect=1 | event=0、effect=0、ledger=0、verification=0，`integrity_check=ok` | 无残留，无需对账 |
| 2 create 提交后 | 真实 `insertScheduleEvent` 已返回（已提交）、账本完成前 | 1 event(version=1, provenance create) + 1 effect(create/v1)；ledger pending、无假回执 | TTL 内 ON PENDING；>TTL → unknown/OPERATION_EXPIRED → reconcile **confirmed_committed**（evidence.type=operation_effect）；ledger 仍 unknown 不改；同 key 重试不新写 |
| 3 写前 | ledger pending 已写、真实写 store 之前 | 无 event/effect；ledger pending | >TTL → unknown → reconcile **confirmed_not_committed**（no_effect）；重试不写 |
| 4 update 提交后 | 真实 update 已提交、账本完成前 | 标题已更新、version=2；create+update 两 effect；ledger pending | reconcile **confirmed_committed**，action=update、resultingVersion=2、currentState=active；重试不重复 +1 |
| 5 cancel 提交后 | 真实软删已提交、账本完成前 | `deleted_at` 已写、version=2；create+cancel 两 effect；ledger pending | reconcile **confirmed_committed**，action=cancel、resultingVersion=2、currentState=deleted；重试仍软删 |

## 3. UNKNOWN 核实与业务对象关联（P0-3）

既有契约/单测（`server/tomorrow/execution/calendarKernel.test.mjs`）：

- “P1.5A effect 回读：缺失/不一致 → UNKNOWN（不谎报成功）；真实 effect 存在时 reconcile 仍 confirmed_committed；有行无凭证（legacy 写）不推断已提交”
- “P1.5A reconcile unknown（有 effect）→ confirmed_committed：不写业务/不改 ledger；实体后改/后删/缺失仍 committed；getCalendarOperation 返回 verification 且 status 仍 unknown”
- “P1.5A reconcile：无 effect 的 unknown → confirmed_not_committed；pending 未到期不判、过期收敛后按 effect 判；迟到 effect 覆盖为 confirmed_committed；非 unknown 不产生核实”
- “P1.5A reconcile 边界：update/cancel 写后崩溃的 effect 核实（action/resultingVersion/currentState 正确）；effect 读失败/核实保存失败 fail-closed；未核实 getCalendarOperation.verification=null；跨 owner 404”

关联证据形状（核实时）：

- `verification.verdict` 为 `confirmed_committed` 或 `confirmed_not_committed`；
- committed：`evidence.type='operation_effect'`，含扁平 `entityId/action/resultingVersion/createdAt`、嵌套 `effect{...}`、`currentState/currentVersion/currentChanged/entityMissing`、`note`；即使实体后来被改/删/缺失，旧 operation effect 仍证明“这次操作当时提交了”；
- not committed：`evidence.type='no_effect'`，entity/version/current* 为 null；
- pending 且未到期 → 不写核实、不判 not_committed；跨 owner → 404；
- reconcile 不改 ledger、不重写业务、不触发通知；账本仍 unknown。

真实进程闭环证据：场景 2/4/5（强杀后从 pending→unknown→reconcile，effect 的 entityId/action/resultingVersion 与真实业务行对应）；场景 6（TTL 过期先 not_committed，旧执行者迟到提交后再次 reconcile 覆盖为 committed，见下节）。全量 P5 已包含并执行上述既有单测。

## 4. 同 key 并发写入次数（P0-4）

证据文件：`server/tomorrow/execution/calendarKernel-process-crash.test.mjs` 场景 7；提交 `5d7c126b`。

- 4 个真实子进程，同 actor/operationId/idempotencyKey/输入，各自真实连接预热后 READY，统一 GO 同时调真实 `createCalendarItem`。
- 连续 9 次：7 次为 3 success（1 fresh + 2 replay）+ 1 pending；2 次为 2 success（1 fresh + 1 replay）+ 2 pending；0 次 unexpected/STORAGE_BUSY/UNKNOWN。
- 每次：恰 1 个 replay:false；event=1、effect=1、ledger=1 succeeded、version=1；所有成功回执同 entityId；pending 逐个新进程同 key 重试全部 replay:true 同 entityId；重试前后 DB 逐字段不变；同 opId 新 key → OPERATION_CONFLICT。

同轮测试还暴露了**多进程同时冷启动**的 SQLite 争锁（`PRAGMA journal_mode=WAL` 在 busy_timeout 之前等）。已由提交 `d6b6eac2` 修复：

- `busy_timeout=3000` 先设再 WAL；WAL 回读确认+有界重试；`migrate()` 改为 `BEGIN IMMEDIATE` + 事务内重新检查 applied；列补齐/seed 同样事务内 recheck；幂等 backfill/ingest 有界重试。
- 新回归 `server/store/sqlite-coldstart-concurrency.test.mjs`（3 tests，`d6b6eac2`；断言补强 `1c2339f9`）：6 个真实无预热进程 × 同key 5轮 / 不同key 3轮 / 直接 ensure 4轮，修复前 3/3 fail（裸 `database is locked`、duplicate column、schema_migrations UNIQUE、STORAGE_BUSY），修复后多次全绿、无上述错误残留。
- 补强后新增 rowid 连续、`sqlite_sequence`、`memories.updated_at` 冻结、schema 已就绪但 seed 表全空窗口；临时去掉 recheck 的负向版本 5/5 失败，证明断言能抓重复 seed。

## 5. TTL 到期与慢操作竞态（P0-5）

证据文件：同文件场景 6；提交 `82d28dc9`。

- 真实子进程通过 exec2 校验后、真正写前暂停；父进程 `NOW+31s` 调 get 将 pending 收敛为 unknown/OPERATION_EXPIRED；首次 reconcile → confirmed_not_committed/no_effect。
- 放行旧执行者：真实 event=1、effect=1 写入；账本已 unknown → `completeOperation(succeeded)` terminal_conflict，kernel 返回 **OPERATION_UNKNOWN 409 retryable:false**，不回假成功；ledger 保持 unknown/OPERATION_EXPIRED 逐字段不变。
- 旧 verification 仍 not_committed；再次 reconcile（NOW+45s）→ **confirmed_committed**，verification 覆盖为最新（仍 1 行）；ledger 不变；同 key 重试不再写，同 opId 新 key → OPERATION_CONFLICT；event/effect/version 不变。

语义提醒：`confirmed_not_committed` 只表示“截至核实时没有 effect”，不是永久不可变结论；迟到提交会推翻它。当前系统不自动重试同 key、不假成功；若上游要把 not_committed 用作补偿/重做的永久依据，需产品/协议层另行决策。该竞态已被实测确认，不是推测。

## 6. Batch 部分失败、乱序重试、单项修正（P0-6）

真实跨进程证据：同文件场景 8；提交 `9bb7c198`。4 个全新子进程跑 4 轮真实 `executeCalendarActions`：

| 轮 | 批 | 结果 |
|---|---|---|
| 1 | `[A成功, B缺start失败, C成功]` | partial，succeeded 2/failed 1；A/C event+effect+ledger；B 无 event/effect、ledger failed TIME_MISSING；2 events |
| 2 | 新进程乱序 `[C, A, B-fixed新op/key]` | 全成功；C/A replay:true 同 entity/版本；B-fixed replay:false 新建；3 event/effect、4 ledger |
| 3a | 新进程重放轮2乱序批 | 全部 replay:true；DB snapshot 与轮2后逐字段 deepEqual |
| 3b | 新进程重发旧轮1 `[A,B,C]` | A/C replay:true 同 entity；B 重放旧失败 TIME_MISSING、不重写；DB snapshot 仍不变 |

最终 event=3、effect=3、ledger=4（A/C/B-fixed succeeded，B 旧 failed）、所有 ledger attempts=1、created_at/updated_at 不变、version 均 1、integrity_check ok。
另有既有 in-process 覆盖（`calendarKernel.test.mjs` 的 Batch 部分成功/unknown/顶层 key 派生/乱序全 replay/重复身份预检），全量 P5 已执行。

## 7. 058–061 历史数据库副本升级与回退（P0-7）

证据文件：`server/store/sqlite-migration-copy-drill.test.mjs`（12 tests）；提交 `75ecd16b`。

- 基线：真实迁移 001–057 + 历史 ensure/seed（64 表/187 行、6 条代表日程含软删/all_day/提醒/多 owner、其他业务数据、自建 legacy_user_notes）；复制文件到独立 drill dir，baseline hash 全程不变。
- 升级：fresh ensure 自动 058–061；migrations 61、表 64→67、+3 索引/+2 触发器/+4 列；旧 6 行旧字段逐项不变并取 version=1、time_zone=Asia/Shanghai、provenance NULL；其他 62 表逐行不变；新表空；integrity ok。升级后真实 create（America/New_York）成功，账本/effect/verification 成对。
- 回退（真实 down，061→060→059→058，每步新连接，不自动前滚）：
  - down 061：仅 time_zone+061 登记消失；ledger/effects/verifications 保留；
  - down 060：删触发器/effect 索引/effects/verifications 表/provenance 列及 060 登记；ledger 保留；
  - down 059：删 version 列+059 登记；
  - down 058：删 ledger+058 登记；
  - 最终 schema（normalized 与原始 sqlite_master）与 baseline 一致；历史行/其他表保留（升级后新写的那条行事行也保留为旧列）；058–061 登记全无；integrity ok。
- 再升级：058–061 重建成功，旧行恢复默认 version=1/上海/provenance NULL；回滚期间删掉的 ledger/effects/verifications 不恢复（为空）；之后真实 create/update 触发器仍可用。
- 可选：已有 060 数据（ledger 3/effects 2/verif 1）只升 061→down 061→再升 061，原数据逐项保留，明确区分“只回 061”与“全量回退 058–061”。

结论：未发现 058–061 down 脚本缺陷；全量回退按设计删除账本/凭证/核实且不恢复，回退前须停写并备份。迁移脚本不会自动执行 down。

## 8. 已知局限 / 未完成

1. **冷启动修复的已知边界**（`sqlite.js`）：
   - 共享总预算已修复（`97a2157e`）：一次 `ensure()`/启动共享 15000ms 单调 deadline（`performance.now`），connect/ensureWalMode→migrate→列补齐→seed→backfill/ingest 不再各阶段重置 15s；事务在 COMMIT 前检查预算，过期则 ROLLBACK；已提交成功不事后报错；预算错保留 `code`/`errcode=5`/message `database is locked`（上游仍按 busy/503 处理）。test4 A–E 覆盖静默等锁、多阶段、冷 seed/迁移跨 deadline、非 busy 原样与重试恢复；负向（旧实现/阶段重置/COMMIT 后抛错/initializedDb 提前置位）均能被抓住。
   - **默认尾延迟仍在**：15000ms 预算 + 最后一次 `busy_timeout=3000` 可让持续单阶段持锁拖到约 16.8s（实测 16.84s）后才报预算错，不是硬性 ≤15s，也不是无限重试；若线上 SLA 要求硬 ≤15s 还需另改最后一次等待策略。
   - warm ensure 已实现零写（`5cbec7f8`）：`backfillSources` 只 UPDATE source 不匹配的行（期望值口径不变，NULL/错值仍修）；`ingestEvents` 全部预期 id 已存在时直接返回、不 BEGIN，缺失时仍原事务 INSERT OR IGNORE/rollback。新 test5 以真实新进程验证已初始化库默认 ensure 后 `total_changes=0`、`data_version` 不变、快照不变，并构造缺 source/删 event 证明仍会补齐且补齐后再跑零写；旧 backfill/旧 ingest 分别会被断言抓住。
   - `ensureWalMode` 在非 WAL 文件系统上会 15s 后抛错（旧代码降级继续）；当前环境 WAL 正常。
2. **TTL 竞态**：`confirmed_not_committed` 可被迟到提交改判；需要产品层确认 how to treat not_committed，当前不假成功/不自动重试同 key。
3. **真实模型评测**：仍未系统化；此前只有单次手动真实模型验收（非 CI、非门槛、不保证所有 provider），P1 的“系统化真实模型评测”仍未交付。
4. **Phase2A–2C 源码/影子执行证据、Phase2D PARKED 原因**：见既有 `PHASE2A-READONLY-TURN-ENGINE.md` / `PHASE2D-SHADOW-HOOK-DESIGN.md`；本包不重复展开，也未声称生产接入。
5. 测试环境：本轮在 Windows + Node v24.14.0 实跑；Linux 完整 P5 未在本地重跑，依赖 CI/后续。
6. PR #60（GPT F2）仍 `ed9d2578` OPEN；DSH 复审 P1-1（800 KiB 实际卡总 JS / 口径）待 GPT 回应，未合、未集成。本包不代表接受其性能口径或声称 PR #60 已通过 DSH 复审。

## 9. 提交索引

| 提交 | 内容 |
|---|---|
| `611370d8` | 060 真实子进程强杀恢复测试 5 场景 |
| `82d28dc9` | TTL 慢执行者迟到提交场景 6 |
| `5d7c126b` | 同 key 4 进程并发场景 7 |
| `d6b6eac2` | SQLite 多进程冷启动争锁修复 + 3 tests |
| `1c2339f9` | 冷启动并发 seed-once 断言补强（负向 5/5 失败） |
| `75ecd16b` | 058–061 历史副本升级/回退/再升级 12 tests |
| `9bb7c198` | Batch 跨进程部分失败/乱序重试/单项修正场景 8；本包落盘前 HEAD |
| `97a2157e` | SQLite 启动共享单调总预算（COMMIT 前检查、过期回滚、预算错保留 busy 语义）+ coldstart 测试 4 |
| `5cbec7f8` | warm ensure 零写：backfill 仅改不匹配行、ingest 全存在跳过；coldstart test5（真实 total_changes=0） |
