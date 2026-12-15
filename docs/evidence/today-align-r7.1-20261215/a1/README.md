# A1 · R7.1（E1 env 检查 + D1 conditional + 最终 after）

> 分支 `dsh/ta-a1-r71`（从 `afdb7434` 开）· worktree `D:\r3tmp\wt-ta-a1-audit` · 施工单 `C:\todaycap\handover\R7.1-回炉短轮-验收判定与施工单-20261215.md`、`docs/plan/agent-ownership-r7.1.md`
> 只读；不改产品/生产；未改 allowlist/规则阈值（E1/D1 为 R7.1 施工单要求的新增检查/口径）。

## 交付（代码）

- `scripts/today-align/env-snapshot.mjs`（新，E1）：
  - `--from-ps1 <start.ps1>` 解析 `$env:NAME='value'`（不执行脚本）→ `--out <out>/env-snapshot.json`；
  - `--from-env` / `--from-json <snapshot>` 亦可；`--emit-ps1 <path>` 生成 prod-like env 供 dot-source；
  - `--check --base <url> [--json <out>]`：对照 `PROD_CONFIRMED`（lead 实测生产 PEB @PID 13692 关键值）+ `runtime-switches.json` 全量 switches + live `/api/health?detail=1` flags（FEED_BATCHES/CARD_SCHEMA_V2 必须 true）+ `/api/tomorrow/feed/batches?timeZone=Asia/Shanghai`（必须 200 且今日 batch items≥1）；
  - 50 个 critical flags（FEED_BATCHES=1、CARD_SCHEMA_V2=1、REAL_MODEL_ENABLED=1、TOMORROW_CHAT_TASK_RULE=1、TOMORROW_SIDE_MEMORY=1、TOMORROW_CHAT_TOOL_LOOP=1、TOMORROW_QUALITY_V1=1、TOMORROW_MEMORY_AUTO_COMMIT=1、TOMORROW_EXTRACT_AUTO_APPLY=1、TOMORROW_DELIVERY_OUTCOME_JOURNAL=1、TOMORROW_STORE_USAGE/MESSAGES/AGENT_TASKS=dual、TOMORROW_RUNTIME_V1=1、TOMORROW_PLAN_V1=0、…）；缺失/不匹配 → `critical_missing`/`critical_mismatch` → fail。
  - 允许 override（记入 `allowedOverrides`，不算 fail）：`TOMORROW_CHAT_RATE_MAX` 0/20、`TOMORROW_CHAT_DAILY_TOKEN_BUDGET` 0/5000000（V1 走查限流放宽；非 Today 功能 flag）；跳过实例路径/AUTHN_ORIGIN/SQLITE/AUTHN_DB/STORE_DATA_DIR/ALLOW_HTTP_LAN/secret。`FEED_BATCHES_CURSOR_SECRET` prod PEB 无、health 报 configured false，不要求（live batches 200 已验证）。
- `scripts/today-align/audit.mjs`：新增 `--env-snapshot`/`--env-ps1`/`--switches`/`--skip-env-check`；`report.envGate`（pass/fail/not_applicable，checks/failures/allowedOverrides/liveProbe）；**envGate fail → gate=fail + gateReasons**；fixture 模式 not_applicable（红证不参与）；`--skip-env-check` 仅诊断。新增 `report.d1.factWorkRefs` / `cross_reads.stats.d1FactWorkRefs`（见下）。
- `scripts/today-align/run-today-align.ps1`：新增 `-Root`/`-EnvSnapshot`/`-EnvPs1`/`-SkipEnvCheck`；未显式给 env 时自动用 `TODAY_ALIGN_ENV_SNAPSHOT` / `TODAY_ALIGN_ENV_PS1` / `D:\r3tmp\start-r71-gate.ps1`（若存在）；把 env args 传给 audit；配置写入 run-meta。
- `scripts/today-align/audit.test.mjs`：新增 E1 env gate 正/反用例（pass、缺 FEED_BATCHES、CARD_SCHEMA_V2=0、无快照 fail）与 D1 conditional fact.workRefs 用例（required/informational/dangling）；**20/20 PASS**。
- `docs/plan/今天对齐标准-v1.md` §11：R7.1 E1 + D1 口径（critical flags、allowedOverrides、live probe、Gate 定义、D1 required/informational、P0 协同）。

## E1 实测（prod-like 3835）

- `env-snapshot --from-ps1 D:\r3tmp\start-r71-gate.ps1 --out .../env-snapshot-3835.json --check --base http://127.0.0.1:3835 --json .../env-gate-3835.json` → **PASS**（79 keys；`live_health_flags:ok` FEED_BATCHES=true CARD_SCHEMA_V2=true；`live_feed_batches:ok` HTTP 200 dayKey=2026-12-15 items=1 first=task-mxni1e6k-bjt1）。
- `e1-recheck-3835.json`：`/api/tomorrow/feed/batches` 200 今日 1 张=带豆包去洗澡；brief `counts {cards:1, firstCard:{id:task-mxni1e6k-bjt1,title:带豆包去洗澡}, pendingTasks:28}`；liveText「今天有 1 张卡片等你看，最上面是「带豆包去洗澡」。任务页还有 28 件待处置…（更新于 05:23）」；tasks/quality `{totalPlan:33, open:29, pending:28, conflictGroups:3, testOpen:2, longOverdue:3}`；board `{todo:29, done:4}`。→ E1 确认：prod-like env 下 Today 批次/首卡正常；R7 的 A-S1-01 批次/首卡失败是 Gate 缺 `FEED_BATCHES=1` 等 env 的误判。
- E1 反例（单测）：缺 `FEED_BATCHES` → `critical_missing:FEED_BATCHES` fail；`CARD_SCHEMA_V2=0` → `critical_mismatch` fail；无快照 → fail。

## D1 conditional `fact.workRefs`（audit 独立核算）

- 必达 = 被工作对象真实引用（`task.result.memoryRefs/memoryLinks/memoryRefIds`、`artifact.sources[]` memory/fact、`artifact.sections[].sourceRefs[]` fact-*）或带 `taskId` 的 fact；其余 informational，不要求 workRef、不造 workRef。
- `report.d1.factWorkRefs`：`requiredCount/coveredCount/informationalCount/totalFacts/danglingWorkRefFacts/verified/workRefs`；`danglingWorkRefFacts`（工作对象引用但 fact 已不存在）→ `cross_reads:d1_workref_fact_missing` p0、`verified=false`。
- `r71-e1-data` 当前：total 46 / required 10 / covered 9 / informational 37 / dangling `fact-9046…`（待 A2 D3 恢复/保留 fact → 应 verified=true、dangling 0）。audit 不创建 workRef、不改 coverage-scan；P0 需将 `fact.workRefs` 边改 conditional（只 required 集合必达；informational 不计；legacy 单列），V2 复核。
- 未引用事实（爸爸钓鱼/家庭偏好）不计必达、不产生违规；详见单测 `D1 conditional fact.workRefs`。

## 中间状态（E1 数据 r71-e1-data，待最终 curated）

- `run-today-align.ps1 -Data r71-e1-data -Base 3835 -Root main -EnvPs1 start-r71-gate.ps1 -Out D:\r3tmp\a1-r71\run-e1`：envGate=pass；audit fail 18（facts 1 金丝雀、tasks 6 重复冲突逾期、materials 6 旧产物、cross 5 旧产物+dangling；D1 dangling 已含）；red-proofs **9/9 PASS**；自测 **20/20 PASS**；coverage-scan（R7 版）exit 3（old orphans）。
- 以上为 R7.1 中间基线，非最终；最终 after 在 `D:\r3tmp\run7\r71-after-data` + 3835/最终 prod-like env 上跑后写入本目录 `after/`。

## 复跑命令

```powershell
# 1) 3835 prod-like env 快照 + 校验
node scripts\today-align\env-snapshot.mjs --from-ps1 D:\r3tmp\start-r71-gate.ps1 --out <out>\env-snapshot.json --check --base http://127.0.0.1:3835 --json <out>\env-gate.json
# 2) 最终 after（合并 dsh/ta-a1-r71 后从 main；或 worktree + -Root main）
.\scripts\today-align\run-today-align.ps1 -Data D:\r3tmp\run7\r71-after-data -Base http://127.0.0.1:3835 -EnvPs1 D:\r3tmp\start-r71-gate.ps1 -Out docs\evidence\today-align-r7.1-20261215\a1\after
# 3) 红证/自测
node scripts\today-align\red-proofs.mjs --out <out>\red-proofs.json
node --test scripts\today-align\audit.test.mjs
```

## 最终 after（v2：r71-final3-data + 审计实例 3842）

**gate=PASS · score=100 · violations=0 · 10/10 域绿 · envGate=pass · coverage-scan PASS(exit 0) · red-proofs 9/9 · audit 自测 23/23 · run 退出码 0**。
证据在 main `docs/evidence/today-align-r7.1-20261215/a1/after/`（`after.json`/`after-summary.md`/`README.md`/`env-snapshot.json`/`env-gate.json`/`coverage-scan.json`/`red-proofs.json`/`audit-self-test.txt`/`run-meta.json`）。

- 最终数据 **`D:\r3tmp\run7\r71-final3-data`**（final2 干净副本删 2 条 test-like 任务：tasks 41→39；清 2 条 tck GA26/brief-schedule GA26 文案；照护清单 1 artifact sources=5、fact-9046 保留、facts 97）；审计实例 **3842**（final3 冻结副本，prod-like env `start-r71-final-audit.ps1`；A1 未重启/未写 3842，也未再触碰 3836）。`after.json.version = v1-17a99d4be060550387daef327ba237da`。
- **v2 取代 final2 旧结论**：V2 发现 final2 残留 2 条 test-like 任务（`plan-190fecb` 开会 desc=会议主题是GA26界面测试；`plan-94a2` 行动清单（4 项） desc=…一分钟后提醒我…）被 A1 旧 `isTestTitle(title)` 漏报 → **已修：tasks_hygiene 复用产品 `taskQuality.isTestTask`（标题+name+description+result.sourceText+result.title）**；`dataMode.taskQualityProbe.productIsTestTaskReused=true`；final3 删除后 `testOrSeed=0`，`testTaskDetails=[]`，`duplicateGroups=0, conflictGroups=0, overdue=1 advisory`。单测新增正反用例（标题正常但 desc/sourceText 命中→必报；清理→0）。
- D3 legacy `fact-9046` 单列（facts/materials 条件化，仅被存活 artifact 引用；未引用污染照报、引用移除即恢复违规）；D1 `required 5/covered 5/informational 41/dangling 0/verified true`；P0 coverage `152 required nodes / orphan 0 / 100% requiredEdges / legacy 26`（fact.workRefs 7/7 conditional）；`long_overdue` 1 条（跟王总开会）为 advisory（§5 非 Gate 红线，仍在 warnings/stats 明示）。
- 新增/调整测试：`audit.test.mjs` **23/23**（E1 env gate、D1 workRefs、D3 legacy facts/materials、tasks advisory、tasks 产品同口径 test 判定）。
- 最新 A1 改动（tasks 产品同口径 + docs/evidence）在本分支 HEAD，待 lead merge；E1/D1/D3/advisory 在前序 commit（a55aa60a/802e53ec/a23c82cf/998613b7）。
- 数据卫生：`r71-final-data` 期间被 V1/其他 walker 并发写入 10 artifacts；最终以 `r71-final3-data`/3842 为准，不再以 final-data 或 final2 的旧 test=0 下结论。
