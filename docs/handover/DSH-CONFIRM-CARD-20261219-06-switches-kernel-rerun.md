# DSH 任务卡 06：开关去留确认 + 日程执行内核去留 + #98/#103 复跑（2026-12-19）

> 发给：DSH。**等你手上的任务做完再做**，不用中断现在的事。
> 背景：轻量化第 1、2 批已合并（#102 删 3 个死模块 −313 行；#104 下线 2 个从未开过的试验开关 −146 行）。剩下的开关和日程执行内核涉及你负责或拍过板的子系统，CC 不单方面动。

## 一、复跑（最优先，决定下一步能不能删大头）

用 `master` 合入 **#98** 和 **#103** 后的版本，跑卡 05 的 **A 组（全关）和 B 组（只开 `TOMORROW_SYSTEM_RECEIPTS=1`）**，每组每套 k=3。命令同卡 05 §1，Windows 不再需要临时 loader。
- 原始结果放到 `docs/plan/card06/`，开只含文件的 PR（同 #99 的做法）。
- CC 按 `docs/plan/card05-review/` 的口径逐条复核后，给出能不能开 S1 的结论。

## 二、开关去留：每行请填「下线 / 保留 / 打开」+ 一句理由

列出的都是**生产关着**的开关。「代码文件 / 测试文件」是引用它的非测试文件数和测试文件数，测试越多，下线要删的测试越多。

| 开关 | 说明（env-registry） | 代码 / 测试 | DSH 决定 |
|---|---|---|---|
| `TOMORROW_CANDIDATE_PIPELINE_ENABLED` | 候选管线（push/feed 旁路） | 5 / **74** | |
| `TOMORROW_EXTRACT_AUTO_APPLY` | 自动记忆由节拍器自动入库（12-14 拍板） | 2 / 3 | |
| `TOMORROW_SEMANTIC_JUDGE` | 语义判断影子（任务卡 20261217-02） | 3 / 1 | |
| `TOMORROW_PLAN_V1` | 复杂请求先出计划再按步执行 | 5 / 5 | |
| `TOMORROW_HABITS` | 习惯 / 目标打卡 API | 5 / 7 | |
| `TOMORROW_SIDE_MEMORY` | 侧聊 → 主对话记忆 | 2 / 1 | |
| `GENERATE_BYPASS` | 独立 generate 特性 | 6 / 10 | |
| `GENERATE_USE_DEFAULT` | unknown kind 降级 default 模板 | 3 / 1 | |
| `CLASSIFY_BYPASS` | judge/classify 旁路 | 4 / 1 | |
| `COLLECT_TYPES` | 采集类型收口 | 6 / 7 | |
| `JUDGE_IMPORTANCE_V2` | 语义重要性三态 v2 | 5 / 2 | |
| `STORE_PROFILE` | 画像存储 | 4 / 4 | |
| `TOMORROW_THRESHOLD_APPLY` | 天级调阈生效（默认影子） | 5 / 1 | |
| `TOMORROW_EXTRACT_JUDGE` | 抽取前先判定（12-08 测评：单次抽取同准、更快） | 2 / 4 | |
| `TOMORROW_CHAT_HANDOFF` | 显式 handoff（需工具循环） | 1 / 7 | |
| `FEATURE_BYPASS` | 离线特征评估 CLI | 3 / 1 | |
| `P5_ENABLED` / `P5_LLM` | P5 演示 API / 预留未实现 | 1 / 1 各 | |
| `TOMORROW_TCK_SPEC` | 卡片写卡规范版本 | 1 / 1 | |

**下线的含义**：删掉开关和「打开时」的那条分支，生产保留现在的行为。只删专测那条分支的测试，在 PR 里逐条列出。每个开关单独一个提交，CI 绿才合，出问题就回滚。

## 三、日程执行内核去留

`server/tomorrow/execution/calendarKernel.js`（2066 行）+ `operationLedger.js`（452 行）+ 迁移 058/060：从所有页面、接口、节拍器、脚本入口都走不到，只有测试和迁移在用。AGENTS.md 把它列为与 DSH 共享的变更。请选一项：
- **A 接上**：给出接线计划和时间。
- **B 下线**：CC 删代码和只测它的测试；迁移 058/060 是否保留（已在生产库里执行过的话，表结构怎么处理）由你定。
- **C 暂留**：写明保留理由和复查日期。

## 回传

把填好的第二节表格和第三节的选择贴回给 CC，或者直接改本文件开 PR。
