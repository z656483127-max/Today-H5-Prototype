# A1 · after 复核（Today-Align v1，main 820647f1）

> 执行：A1 用 `D:\r3tmp\wt-ta-a1-audit\scripts\today-align\audit.mjs`（含 trace 假阳性修正，待合入 main）+ `--root C:\Users\Administrator\Desktop\Today-H5-Prototype`（after 代码），hybrid：`--data D:\r3tmp\run7\after-data --base http://127.0.0.1:3832`（只读；3832 健康 200）。
> **最终 after.json 快照**：`generatedAt=2026-12-14T20:56:17.855Z`，version `v1-65bfdedba9e6f8fb792cbffca2df14e6`，业务日 2026-12-15，owner beta05→own-29f1…
> ⚠️ after-data 在复核期间被其他 agent 写（20:56:04Z 新增 `我替你办成了：生成了文件《visual-12-15-…》` fact + 2 个新产物；20:53Z 首次跑为 18 条、score 65）。本目录保留最终 20:56Z 快照；残余类别稳定。
> 未改 allowlist、未放宽任何规则；未改产品代码（仅 A1 worktree 修 audit trace 读取并在本 after 目录落证据）。

## 结果（before 修正后口径 → after）

| 指标 | before（修正后） | after（20:56Z） | 变化 |
|---|---|---|---|
| gate | fail | **fail** | — |
| score | 9 | **61** | +52 |
| violations | 96（p0=80,p1=16） | **21（p0=17,p1=4）** | −75 |
| 域通过 | 0/10 | **6/10** | +6 |

| 域 | 权重 | before score / v | after score / v | after p0/p1 | 判定 |
|---|---|---|---|---|---|
| static_surfaces | 12 | 0 / 27 | **100 / 0** | 0/0 | ✅（A4 动态化） |
| routes | 10 | 65 / 2 | **100 / 0** | 0/0 | ✅（A4 suggestions 404 消失；聊天层口径已修） |
| brief_consistency | 14 | 0 / 7 | **100 / 0** | 0/0 | ✅（A5 同源/字段齐） |
| facts_hygiene | 14 | 0 / 5 | **50 / 2** | 2/0 | ❌ 残余 2（见下） |
| insights_quality | 10 | 0 / 19 | **100 / 0** | 0/0 | ✅（A5 过滤） |
| tasks_hygiene | 12 | 0 / 7 | **0 / 6** | 5/1 | ❌ 残余 6（见下；仅建议未处置） |
| materials_quality | 14 | 0 / 14 | **0 / 6** | 6/0 | ❌ 残余 6（旧产物未重生成） |
| feed_truth | 6 | 50 / 2 | **100 / 0** | 0/0 | ✅（A5 真按 prompt 筛 / 探针过） |
| source_truth | 6 | 0 / 8 | **100 / 0** | 0/0 | ✅（A5 真 probe 后 active） |
| cross_reads | 8 | 0 / 5 | **0 / 7** | 4/3 | ❌ 残余 7（旧产物 + 新产物列表丢 origin + curate 归档导致 dangling） |

- red-proofs（本目录 `red-proofs.json`）：**9/9 PASS**，clean baseline gate=pass score=100 0 违规，final clean 同；R1–R9 + R9b 全部 before 红→恢复绿。`realBaseline`（data-only after-data）gate=fail，残余：facts 1 / tasks 6 / materials 14?（data-only 无 API list；fixture 之外的当前 after-data 旧产物）等，仅作 sanity，不参与 pass/fail。
- audit self-test（`audit-self-test.txt`）：**18/18 PASS**。
- coverage-scan（P0 agent；main run 生成 `coverage-scan.json`）：**exit=3 / gate fail**（见下 §4）。

## 残余违规（如实；不豁免）

### A. facts_hygiene（2，p0×2）
1. `fact-eb39e8b7-95f1-4d18-9a63-7e5ef611758f`「一个关键密码：橙色瀑布 40」— A2 factKind=`user_fact`（default）保留；audit 内置分型把「关键密码/口令/关键码」判为 `meta_test`（疑似 QA 凭据/金丝雀，不是稳定用户事实）。**需 lead/A2 判定**：按 meta_test 归档（推荐）或如确认真实用户数据则明确裁定并收窄规则（不是进 allowlist）。
2. `fact-5ac51c41-b28e-4fdb-884e-bca2a4e07305`「我替你办成了：生成了文件《visual-12-15-20261214205603-567z.html》」— **20:56:04Z 新写入**（after-data 正被其他 agent 使用；新产物 autoCommit 仍把 system_outcome 写进 facts）。A2 的 autoCommit 写入侧修复未覆盖此路径或该写入来自旧代码实例；需 A2/lead 查写入源并清理/过滤（读口 proactive/insights/profile 已干净，但 facts 本体仍脏 → 按 T2 仍违规）。

### B. tasks_hygiene（6，p0×5 + p1×1）
- 重复/冲突（未处理）：`交季度报告`×2（due 2026-12-17 / 12-20）、`取快递`/`去取快递`×2（due 12-15 / 12-20）、`睡觉`×2（一有一无 due）。A5 `/api/tomorrow/tasks/quality` 仅输出建议（autoMerge:false），A2 curate 只归档测试/验收/虚构，**未对真实重复/冲突标 ignored/合并**；阈值「未处理重复组=0、未处理冲突组=0」未达。
- 长期逾期 3：`跟王总开会`、`和李总开会（明天下午3点）`、`和李总开会`（>7 天、pending/空）。
- 建议：lead/用户决定 merge/保留/ignore（冲突 due 不可自动合并），curate 副本 apply 或任务 disposition=ignored；或 A5 提供可确认清理动作。测试/seed 任务（基线 52）与「一分钟后提醒」已清 0，逾期测试不重复提醒已达成。

### C. materials_quality（6，p0×6）+ cross_reads（7，p0×4 + p1×3）— 均围绕 3 个旧产物
旧产物 `客户提案`(HIroE…)、`带豆包去洗澡 · 周报`(k3j2…)、`带豆包去洗澡 · 照护清单`(XG-ws…) 保留但未重生成/未清来源（A3 新生成路径已修；新产物探针/来源通过）：
- 客户提案：`repeated_source` 3（fact-925×2、fact-52af×2、fact-c26×5 节）；`sourcesCount=5` 但 `sources=[]`（manifest 缺）；5 个 section refs 未列 manifest；缺 `origin`。
- 周报：`unrelated_source` 1（「我周五要交方案…」）；缺 `origin`。
- 照护清单：`sources`/sectionRefs 引用 `fact-9046…`（原「验收任务a5be3a开会」）——A2 curate 已把它归档/移出 memory，但旧产物仍引用 → `dangling_source_ref`（materials）+ `source_ref_unresolved` + trace `available=false`；`unrelated_source` 4（周五交方案/派发后台任务/验收任务a5be3a开会/这周任务堆8个）；raw origin=`chat.document` 但 `/api/tomorrow/artifacts` 列表投影 origin=null（`artifact_list_origin_dropped`）。
- 20:56Z 新增两个 `今天的安排` 产物（`ZEHq…`,`zM7I…`）：raw origin=`chat.visual`/`chat.document`，但列表投影 origin=null → 再增 2 条 `artifact_list_origin_dropped`（p1）。新产物本身 trace 来源 available、无重复/无关源（audit 通过）；仅列表丢 origin。
- 建议（回炉优先）：A2 与 A3 协调——a) 对 3 个旧产物**重生成/补全 manifest/去重/去无关源/去已归档 fact**，或按 legacy 归档（不可核实的照护清单旧源；客户提案/周报可重生成）；b) A2 curate 归档事实前检查被 kept artifact 引用（保留 or 同步清 artifact refs）；c) A3 修 `listOwnerArtifacts`/API 投影保留 `origin`（care-list 已有 raw origin 仍被丢）；d) 新写入 autoCommit 不要再把「我替你办成了…」落 facts（见 A.2）。

### D. 独立 P0 coverage-scan（非 A1 域；main run 自动调用）
`coverage-scan.json`：**gate fail，exit 3**；`ownerOrphan==0` fail（8）、`sourceOrphan==0` fail（19）、`requiredEdges==100%` fail（67.33%，8/13 条必达边未满：tasks.source 47/55、facts.workRefs 0/95、artifact.anchor 2/3（客户提案）、scheduleEvents 4/4 缺源、routines 1/1、projects 1/1、notifications 1/2、documents 20/24）；未解析引用 2（照护清单→fact-9046）；legacy 25 单列。需 P0 agent/lead 处理；run 脚本总 exit=1 同时受 audit fail 与 coverage exit 3 影响。

## before 修正（corrigendum）
初版 before（20:41Z，`../before.json` 在 main 仍为原始 100/p0 84 版本）中 cross_reads 9 条含 4 条 task 来源 `trace_unavailable_source_ref` 假阳性：audit data-only 直接 `getWorkTrace` 时 `authnEnabled()=false` → `store.tasks.list` 走 legacy 8 条，任务解析不到；对照 live 3832 `/api/tomorrow/work/trace`（任务 available:true）后修复：hybrid 优先 live trace；data-only 直调设 `TOMORROW_AUTHN_ENABLED=1`。修正后 before：cross_reads 5（4 origin + 1 list origin dropped）、totals **96（p0=80,p1=16）**、score 9、gate fail 不变。`before-corrected.json` 为本目录内可比的修正版；`../before.json` 仍为原始 100 版（待 lead 合并 A1 修正 commit 后同步，或直接用本目录 `before-corrected.json` 对比）。**未改任何规则阈值或 allowlist。**

## 结论/建议
- after **未达 Gate**：score 9→61、6/10 域绿；残余 21 条集中在 **旧产物/跨读口（materials 6 + cross 7）**、**任务未处置重复冲突逾期（6）**、**facts 2**。不建议现在宣称最终 Gate pass；建议按 D→C/A→B 回炉（约 1 个短轮）：P0 coverage 残余由 P0 agent 收敛；A2/A3 清旧产物+dangling+list origin+autoCommit；lead 决策/执行任务 merge/ignore+逾期归档；A2 归档 password canary。
- 可复跑：`node D:\r3tmp\wt-ta-a1-audit\scripts\today-align\audit.mjs --owner beta05 --data D:\r3tmp\run7\after-data --base http://127.0.0.1:3832 --root C:\Users\Administrator\Desktop\Today-H5-Prototype --json <out>.json --md <out>.md --trend --trend-from <before-corrected.json>`；或合并 A1 修正 commit 后用 `run-today-align.ps1 -Data ... -Base ... -Out ...`。
- 文件：`after.json`（= `audit.json`，含 trend）、`after-summary.md`（audit 生成）、`audit-summary.txt`、`before-corrected.json`、`red-proofs.json/.log`、`audit-self-test.txt`、`coverage-scan.json/.log`、`run-meta.json`（首次 20:53Z run 元数据；audit.json 已用 20:56Z 修正版覆盖）。
