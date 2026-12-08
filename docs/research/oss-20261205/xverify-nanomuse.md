# 核验：distill-nanomuse.md（nanoMuse 机制蒸馏）

> 核验方式：只读。GitHub REST API（repo/star/license/pushed_at）+ raw 源码与文档（README、nanomuse/memory/store.py、consolidate.py、docs/sentinel.md）。未改本地代码。
> 核验日期：2026-12-05。抽查 8 条关键断言。

## 结论

**高保真。7 条属实、1 条夸大、0 条错误。** 三处"高危可编造"机制（before/after 账本+restore、IDF+CJK bigram、model proposes/module decides）全部在源码中逐字成立；Sentinel 的 6 级决策梯子、taint、grant key、6 档审批也与 docs/sentinel.md 完全对应。唯一问题是把项目定性为"Meta Muse 的开源复刻"。

## 断言逐条

| # | 报告断言 | 结论 | 证据 |
|---|---|---|---|
| 1 | 仓库存在；GPL-3.0；v1.0.10；arXiv:2610.08699 | 属实 | API `nano-muse/nanoMuse`：license gpl-3.0、created 2026-09-23、stars 3,899；README 徽章与 citation 均指 arXiv:2610.08699，正文 "Latest: **1.0.10 Bridge**" |
| 2 | "Meta Muse 的开源复刻" | **夸大** | README 原文是 "in the style of Meta's [Muse]"（风格参照），并明确 "nanoMuse is an independent community project, not affiliated with or endorsed by Meta Platforms, Inc."；实现基于 OpenMinis 1.13 修改。是"受 Muse 启发的独立开源项目"，不是复刻 |
| 3 | 记忆有 before/after 变更账本，可 restore 撤销 | 属实 | store.py 建表 `memory_log(id, at, action, before, after, reason, restored)`；`_log()` 每次 merge/drop/forget 写 JSON before/after；`restore(change_id)` 删 after、回插 before、置 restored=1 |
| 4 | 检索 = IDF 加权 + CJK bigram，无 embedding 也可用 | 属实 | `_WORD_RE = [^\W_\u3400-\u9fff]+`，`_CJK_RE` 逐字取 bigram；`search()` 打分 `Σ log((n+1)/len(hits))`（即 IDF）＋整句命中 `log(n+1)+1.0`；embedding 仅作第二路融合（`MemoryIndex`） |
| 5 | "模型提议、程序决定"；no-new-words 守卫；用户写的行不删；单 pass ≤20%（至少 4 行）；≤150 行；issue #270 | 属实 | consolidate.py 原文 "The model proposes; this module decides."；`MAX_LINES=150`、`MAX_REMOVED_SHARE=0.2`、`MIN_REMOVED=4`；`_no_new_words()` 逐词/逐 CJK 字校验，注释写明 "a guard that cannot judge must not approve (#270)"；drop 时 `if item.source == "user": skipped` |
| 6 | Sentinel 6 级决策梯子（deny→rules→名单→risk×mode→taint→warning，后两级只升不降）；grant key=工具:目标；6 档审批；默认 1h 超时 | 属实 | docs/sentinel.md "Decision order" 1–6 条与报告逐条一致；grant key 例 `web_fetch:example.com`、`shell:git`、`send_email:alice@…`；审批答案 Deny/Once/For this conversation/Until restart/For 24 hours/Always；"unanswered card times out after `server.approval_timeout` (default one hour) and counts as deny"；`auto` 仍受 taint/警告约束 |
| 7 | 记忆写入 risk=moderate（remember/forget）；vault 占位符与 `[REDACTED:NAME]`；audit.jsonl；Linux bubblewrap 沙箱 | 属实 | sentinel.md 风险表：remember/forget=moderate（"what is remembered shapes every later turn"）；vault Fernet 加密、`{{vault:NAME}}` 执行前替换、输出泄露替换 `[REDACTED:NAME]`；`audit.jsonl` 每消息/回合/决策/工具调用一条；bubblewrap 命名空间/home 不存在/默认无网络 |
| 8 | 跨设备：relay 只转发、审批回发起设备、任务在目标设备执行；turn_id 幂等 | 属实（要点核到，幂等细节未逐条核） | README："Each device runs its own agent… they meet on the relay"; "Approvals come back to the device in your hand"; "Your phone's screen and your computer as its hands"；hub 帧/重连幂等只在 docs/hub.md 声称（本次未抓取） |

## 次要偏差（不影响结论）

- 报告数据模型表把 `memory_log.action` 枚举写成 `[merge|rewrite|drop|forget]`；源码里 `MemoryChange` 注释为 `merge | rewrite | drop`，实际 `_log` 调用为 replace(merge/调用方传入)、drop、forget——`rewrite` 未在已读代码中找到独立写入点（可能由工具层传参）。
- "问题事实保留新事实并注明 moved from …" 是 tidy prompt 的近似（原文示例 "Lives in Beijing, moved from Shanghai in 2026"），不是硬编码字段。

## 本轮未覆盖

- docs/hub.md 的帧级协议、turn_id 幂等/中断不重发；cloud/ relay 的 SQLite 表结构；Android 端 Markdown 记忆与 Python SQLite 的差异实现；30+ provider 适配细节。
