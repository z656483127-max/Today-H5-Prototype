# D11 证据卫生 · 大文件归档说明（R7.1）

按施工单 D11：`p5-tail` 不再入库；>1MB raw evidence / 完整下载正文移出仓库，仅保留摘要、脚本与代表性截图。
以下文件已从 `docs/` 移至仓库外归档目录 **`C:\todaycap\r7.1-evidence-archive\`**（文件名以 `__` 代替路径分隔符）：

| 已移出文件（原仓库相对路径） | 归档文件 |
|---|---|
| `docs/evidence/today-align-r7-20261214/p5-tail.txt`（2.27MB） | `docs__evidence__today-align-r7-20261214__p5-tail.txt` |
| `docs/evidence/memory-closure-r6-20261215/p5-tail.txt` | `docs__evidence__memory-closure-r6-20261215__p5-tail.txt` |
| `docs/evidence/memory-closure-r5-20261214/p5-tail.txt` | 同名规则 |
| `docs/evidence/memory-closure-r4-20261214/p5-tail.txt` | 同名规则 |
| `docs/evidence/memory-closure-r3-20261214/p5-tail.txt` | 同名规则 |
| `docs/evidence/today-align-r7.1-20261215/a2/curate-undo.json`（1.08MB） | `docs__evidence__today-align-r7.1-20261215__a2__curate-undo.json` |
| `docs/evidence/today-align-r7-20261214/a2/curate-undo.json`（1.06MB） | `docs__evidence__today-align-r7-20261214__a2__curate-undo.json` |
| `docs/handover/today-align-walk/evidence/user-walk-before.json`（1.41MB） | `docs__handover__today-align-walk__evidence__user-walk-before.json` |
| `docs/handover/today-align-walk/evidence/user-walk-after.json`（1.25MB） | `docs__handover__today-align-walk__evidence__user-walk-after.json` |
| `docs/handover/today-align-walk/evidence/user-walk-r71.json`（1.19MB） | `docs__handover__today-align-walk__evidence__user-walk-r71.json` |
| `docs/handover/today-align-walk/evidence/user-walk-r71-final.json`（1.15MB，最终 3844 模型复走 raw；摘要/结论在报告 §14 与 `r71-final-3844-summary.json`） | `docs__handover__today-align-walk__evidence__user-walk-r71-final.json` |

保留在仓库的替代摘要：
- `docs/evidence/today-align-r7.1-20261215/p5-summary.txt`（p5 最终 tests/pass/fail/skip；全日志归档 `p5-r71-final.log`）
- `a2/curate-apply-summary.json`、`dry-run-summary.json`、`README.md`、undo/restore 对比摘要（`recovery-*-compare.txt`）
- V1 报告 `docs/handover/today-align-walk/user-walk-report.md`（含 §12/§13 结论与证据索引）；V1 脚本/摘要/79 张代表截图 `shots/r71/**` 保留
- V2 报告 `docs/handover/today-align-walk/cross-validation.md` + `v2/r71/**` 摘要/检查/探针产物原文保留

未移出：`docs/archive/tomorrow-muse/**`（既有产品归档文档，非本轮 evidence）。
`p5-tail` 之后不再入库；本轮最终 p5 全日志在 `C:\todaycap\r7.1-evidence-archive\p5-r71-final.log`。
