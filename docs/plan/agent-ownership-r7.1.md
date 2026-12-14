# R7.1 回炉短轮 · Ownership / 派单（2026-12-15）

> 唯一施工单：`C:\todaycap\handover\R7.1-回炉短轮-验收判定与施工单-20261215.md`（D1–D12 决策、E1/P0/B1/B2/B3 阻断项、Gate pass 定义）。
> 基线：`afdb7434`（R7 分支，保留不合并）；新分支 `dsh/today-align-r7.1-20261215`（main worktree 已切）。各分身从 `afdb7434` 开 `dsh/ta-<role>-r71`（在各自 worktree `git checkout -b ... afdb7434`；不改 main；独立 commit/push）。
> 边界不变：不写生产/不部署/不 push master/不动演示链；curation apply 仅副本；E1 之前不盲修 Today。
> **Gate pass 定义**：E1 + P0 coverage（最终 curated 基线：ownerOrphan=0/sourceOrphan=0/requiredEdges=100%，conditional 规则写清）+ A1 audit 0 违规/10 域绿 + V1 完整走查 S0=0/S1=0/6 项体感≥4 + V2 全量 S0/S1=0 + p5/tsc/build/db-check/arch + red proofs + D11 证据卫生。任一不过不交。

## 角色 / 写范围 / 交付
| 角色 | 分支(从 afdb7434 开) | 写范围 | R7.1 交付 |
|---|---|---|---|
| Lead | `dsh/today-align-r7.1-20261215` | 集成/登记/最终报告/Gate env 脚本/证据卫生 | E1 Gate env 真相；合并/复跑/p5/报告 |
| A1 `a1-audit` | `dsh/ta-a1-r71` | `scripts/today-align/**`（除 `coverage-scan/p0-backfill/curate-baseline` 归 P0/A2）、`docs/plan/今天对齐标准-v1.md` | E1 env 检查（缺关键 flag→Gate fail）；audit 规则按 D1 conditional `fact.workRefs`（工作引用事实才必达）；最终 after 全量（prod-like env+最终 curated）：目标 0 违规/10 域绿；红证 9/9+变体；审计测试 |
| A2 `a2-data` | `dsh/ta-a2-r71` | `scripts/today-align/curate-baseline.mjs`、`server/tomorrow/memory/**`（factKind/成就写侧）、curate 测试、`docs/evidence/today-align-r7.1-20261215/a2/**` | D2 金丝雀归档；D3 旧提案/周报归档、照护清单保留+fact-9046 不归档（curate 规则）；D4 任务重复冲突（睡觉/开会/取快递/交季度报告）归档/忽略、testOpen 清、计数；B2 通知验收归档、成就 system_outcome 不写 raw facts（或读侧隐藏）、U2 复盘/偏好数据侧；最终 curated baseline `D:\r3tmp\run7\r71-after-data`（可 undo/restore）；只副本、不写生产 |
| P0 `p0-coverage` | `dsh/ta-p0-r71` | `scripts/today-align/coverage-scan.mjs`、`p0-backfill.mjs`、`server/tomorrow/application/workOverview.js`、`app/api/tomorrow/work/overview/route.js`、`p0/**` | D1 conditional 规则（fact.workRefs 仅工作引用；legacy 单列；ownerless/归档不计）；最终 curated 基线重扫 before/after：目标 ownerOrphan=0/sourceOrphan=0/requiredEdges=100%；保留对象补来源/回填/归档清单；与 A2 协调最终基线；不伪造 |
| P0-write `p0-write`（新） | `dsh/ta-p0-write-r71`（wt `D:\r3tmp\wt-ta-p0-write`） | 新写入路径（只增字段/测试）：`server/tomorrow/application/tasks.js`（tasks 新写 source* 字段）、`application/events*`/`routines*`/`projects*`、`application/notifications*`、`application/documents*`、`application/facts*`（不改 memory/factKind，A2 负责）、相关测试 `server/tomorrow/p0-write-source.test.mjs` | 新建对象带来源/外键（facts conversationId/messageId/turnId/origin/kind；tasks sourceConversationId/sourceMessageId/sourceKind/sourceBasis；events/routines/projects/notifications/documents 来源）；facts→workRefs 仅工作引用；测试“新建→coverage 达标”；不破坏既有 p5 |
| A3 `a3-materials` | `dsh/ta-a3-r71` | `server/tomorrow/generate/**`、`chatArtifactRegistry.js`、`workPipeline.js`、`chat/reply.js` 材料相关、`app/api/tomorrow/artifacts/**`、`application/workActions.js`、A3 tests | B3：客户版提案 gaps≤3/无 23 待补/空表格/回复数字一致（无数据短稿或 1 问）；星期/日期 Asia/Shanghai（2026-12-15=周二，docx/visual/filename）；D6 weekly 新版本登记/列表/任务材料/trace 可见+旧 hash 可下载（R3 版本修订）；回归测试+证据 |
| A5 `a5-quality` | `dsh/ta-a5-r71` | `public/js/tomorrow-today.js`、`tomorrow-memory.js`、`tomorrow-tasks.js`（hygiene UI 片段）、`tomorrow-v4.js`（全景/标签片段）、`application/brief*`、`insightQuality.js`、`insight/hot|bundles` route、`proactive*`、`taskQuality.js`、相关测试 | B1（E1 后）Today 批次/首卡/计数同源/`。，` 清理；B2 任务 hygiene UI 提示 + 通知/复盘/重要发现偏好/标点（数据由 A2）；B3 动态标签 D7、全景内部字段 D8、照见主题名/元词；测试+截图/证据 |
| V1 `v1-walk` | `dsh/ta-v1-r71` | `scripts/today-align/e2e/**`、`docs/handover/today-align-walk/**`（只读产品，不改产品） | **先 E1**：在 prod-like env 副本上复验 Today（feed/batches 200=1 带豆包/首卡/hero/28 vs 20/`。，`）；E1 确认后再完整复走 U1–U7：S0=0/S1=0/6 项体感每项≥4；新截图/报告/commit |
| V2 `v2-redteam` | `dsh/ta-v2-r71` | `scripts/today-align/verify-*`、`docs/handover/today-align-walk/v2/**`、`cross-validation.md`（只读产品） | 全量复测：注入/14 探针/越权/时区/allowlist/红证 8 变体；D1 conditional 规则审查（非放水）；E1 env 复核；S0/S1 0；新证据/报告/commit |

## 决策要点（施工单 §2，必读）
- E1：`FEED_BATCHES=1`、`CARD_SCHEMA_V2=1` 等生产同款 env；缺 flag→Gate fail；先用 prod-like env 重跑 V1 Today 复验再判断真实计数问题。
- D1：coverage 只在最终 curated 基线算；archive/owner=NULL 不计；`fact.workRefs` 仅工作引用事实必达（informational 其余）；ownerless 归档；保留对象必须有 owner 内可核验来源；写侧必须补。
- D2：QA 金丝雀「关键密码：橙色瀑布 40」归档 meta_test。
- D3：旧客户提案/周报归档；照护清单保留 + fact-9046 恢复/保留；旧产物不再 clean 材料出现。
- D4：睡觉×3/开会×2/取快递×2→保留 1 其余归档/忽略；交季度报告×2→保留 1 另 1 重复归档/ignored；UI 提示；testOpen 清；计数同源。
- D5：客户版≤3 待确认/无空表格/无 23 待补/回复一致。
- D6：weekly 新版本必须进 artifacts/任务材料/trace/W6，旧 hash 可下，保留版本历史；修订 R3 首次限制。
- D7/D8：动态诚实标签（非 AI 主题不写按指示）；全景无内部字段；照见主题名/无元词。
- D9：U2 复盘记忆新增=实际；简单偏好不进重要发现；`。，` 清理。
- D10 后置：/admin/params、/manage.html 壳、先逛逛遮挡、记一件事只进记忆、S4/S7。
- D11：删 `p5-tail.txt`（2.3MB）与 >1MB raw evidence/全量 docx/html；只留摘要+代表截图+脚本；不提交密钥/生产副本。
- D12：不写生产/不部署/不 push master/不动演示链。
