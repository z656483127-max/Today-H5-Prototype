# 语义检索补偿 PoC 证据（2026-12-14）

- `poc-recall.py`：只读 `C:\todaycap\view-data\memory.json` 中 beta05 的 66 条 global 事实；近似当前 R4 `contentHits` 的 CJK bigram 口径作为基线，对照"概念词表扩展 + 与基线 RRF"。
- `poc-result.txt`：18 个问句（12 开发 + 6 留出）结果 —— 基线 10/18 命中，扩展 18/18；噪音问句不触发扩展。
- 局限：概念词表为手工（11 组、个人助理常见域）；为离线模拟、未改生产代码；开放域同义/绕弯仍会漏 → embedding 仍为目标能力。
- 关联交验与蒸馏文档：`docs/plan/2026-12-14-语义检索补偿-XAgent交叉验证与蒸馏.md`。
