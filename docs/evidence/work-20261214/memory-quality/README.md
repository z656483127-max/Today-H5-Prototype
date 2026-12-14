# W3 记忆质量 / 锚点 / 判断留痕 · 证据（2026-12-14）

数据来源：`C:/todaycap/copy-anchors`（生产 `view-data` 的只读副本；未写生产）。脚本：`scripts/evidence-memory-quality-20261214.mjs`。

## 主题覆盖（全量 owner；只读）
- before：total=154，themed=102（66.2%），unlabeled=52（33.8%）。
- after（memory/topics.js 保守规则只读预估）：themed=149/154（96.8%），unlabeled=5；剩余未标注：5 条（多为身份/暗号/测试标记/碎片）。
- beta05（own-29f1a908…）：total=65，before 61/65（93.8%），after 65/65（100%）；pendingCount=0。
- 结论：全量「约 34–35% 未标注」主要来自 beta05 之外账号 / 历史 / 验收写入（最大来源 own-dab84c 的 20 条「我替你办成了：生成了文件…」工程记录，以及 own-113f95c 的身份/测试类）；beta05 本身 6.2% 未标注。

## 幂等回填（临时副本）
- 一次回填 47 条；第二次 0 条（idempotent=true）；text/version/时间不变=true；回填后实际 themed=149/154（96.8%）。

## 锚点（beta05）
- 覆盖：complete=30 / partial=35 / unknown=0；exact 原话=24，fuzzy=4（coverage=partial），投影事件=44，文件来源=6；workRefs 命中=0（快照 runs.memoryRefs=0、无 work-artifacts 登记 → 空；coverage 仍 complete=三来源可读）。

## 判断留痕（beta05，上限 500）
- total=357；counts={"memory":114,"task":235,"event":2,"artifact":0,"claim":0,"verifier":6}；limitations=6 条（chat.claim/guard 仅 SSE、ak7 路由未落盘、任务改期无历史表等）。

## 垃圾过滤 / MERGE
- isJunkFact：17 个垃圾样例全部命中=true；15 个正常事实全部保留=true；addPending 实测 added=2 dropped=4。
- MERGE：规则路径接线=true；模型路径接线=true；临时 store 合并 1 条、撤回=true；生产快照 merge 失效条目=0；beta05 规则重复组=1。

详见同目录 JSON（脱敏：不含健康/财务/家庭等敏感原文）。
