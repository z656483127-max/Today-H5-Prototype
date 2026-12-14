# A1 审计/红证工程 · 证据目录（Today-Align v1）

> 分支 `dsh/ta-a1-audit`（从 `origin/master 85eb54c7` 开）· A1 只写审计工具/标准/自有证据，不改产品代码、不改 public、不改 allowlist 蒙混。
> 标准与口径：[docs/plan/今天对齐标准-v1.md](../../../plan/今天对齐标准-v1.md)

## 文件

| 文件 | 说明 |
|---|---|
| `before.json` | before 体检报告（hybrid：冻结快照 `D:\r3tmp\run7\a1-before-data` + live 只读 3831；`generatedAt` 2026-12-14T20:41:53Z；**修正后** `gate=fail`, `score=9`, `violations=96/p0=80/p1=16`, 10/10 域红；见 `corrigendum`：初版 100/84/16 含 4 条 task trace 假阳性已移除，cross_reads 9→5；gate/score 不变） |
| `audit.json` | 同上（run 脚本写出的原始名） |
| `before-summary.md` | before 每域分数/违规 top/例子摘要（与 before.json 对应） |
| `audit-summary.txt` | `run-today-align.ps1` 的 audit 摘要输出（人类可读） |
| `red-proofs.json` | 9 项红证结果：9/9 PASS，clean baseline gate=pass，每项 before 必红→恢复 clean 必绿；`realBaseline` 附 before 快照 data-only 红证 sanity |
| `red-proofs.log` | 红证运行日志（9 项 before/after 断言行） |
| `audit-self-test.txt` | `node --test scripts/today-align/audit.test.mjs`：18/18 PASS（含 A4 sourceRefs 对象/starter 契约） |
| `run-meta.json` | 一键脚本配置/步骤退出码/输出路径（audit exit=1 因 gate fail；red-proofs/self-test exit=0） |

## 复跑

```powershell
# before（只读 a1-before-data + 3831；不要写生产）
.\scripts\today-align\run-today-align.ps1 -Data D:\r3tmp\run7\a1-before-data -Out docs\evidence\today-align-r7-20261214\a1

# after（lead/A2 清理后的副本 + 3832；建议新目录）
.\scripts\today-align\run-today-align.ps1 -Data D:\r3tmp\run7\after-data -Base http://127.0.0.1:3832 -Out docs\evidence\today-align-r7-20261214\a1\after

# 单独 audit / 红证 / 自测
node scripts/today-align/audit.mjs --owner beta05 --data D:\r3tmp\run7\after-data --base http://127.0.0.1:3832 --json <out>.json --trend
node scripts/today-align/red-proofs.mjs --out red-proofs.json
node --test scripts/today-align/audit.test.mjs
```

## 隔离/只读声明

- audit：文件只读、SQLite `readOnly:true`、HTTP 仅 GET（另 authn/login 建只读会话，不写 store）；不调用 `/api/chat` 或任何写接口；不触发模型（feed 行为探针用 stub `fetch`，不访问网络）。
- red-proofs：在 `os.tmpdir()` 建隔离 temp root + 合成最小合规 fixture；只复制 `intentRouter.js`/`workTime.js` + 写入冻结旧 `x9Feed.js`；旧 bug 用**冻结实现**注入（不依赖工作树当前是否已修）；用后删除（`--keep` 才保留）；不修改工作树产品代码/数据。
- run 脚本：拒绝生产路径（`view-data|view-authn|todaycap\view`）；不写 `D:\todaycap`；默认只读 run7 快照；不部署、不清生产。

## 结果摘要（before）

- gate=fail，score=9，96 violations（p0=80，p1=16），10/10 域红。域分数：static 0 / routes 65 / brief 0 / facts 0 / insights 0 / tasks 0 / materials 0 / feed 50 / source 0 / cross_reads 0。
- **corrigendum**：初版 before（20:41Z）为 100 violations/p0 84（cross_reads 9），其中 4 条 `trace_unavailable_source_ref`（全为 task 来源）是 data-mode 直调 `getWorkTrace` 未开启 owner-scoped authn 投影的假阳性；after 对照 live trace 后修复并修正 before.json→96/80/16、cross_reads 5。gate/score 不变（fail/9）。未改阈值/allowlist。
- 红证 9/9（R1–R9 + R9b）；clean baseline gate=pass、score=100、0 违规；final clean 同。
- 自测 18/18（含 A4 sourceRefs `{type,id,label}` 对象与 starter 空 refs 契约）。
- 未做/限制：`--base` only 时 artifacts sections 细粒度不在列表 API（需 `--data`，否则 materials coverage incomplete→gate fail，不假绿）；`/api/chat` 实际路由只读用 `deterministicTaskEligible` 交叉核对（不 POST chat）；`coverage-scan.mjs` 属 P0 agent，本分支无文件，run 脚本/`cross_reads` 兼容其存在（合并后自动跑）；materials 无关源为可解释 bigram/黑名单启发式；未改产品代码、未合并/部署。
