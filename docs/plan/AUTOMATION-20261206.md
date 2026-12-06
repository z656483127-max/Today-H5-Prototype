# 自动化任务设计 v2（cc 啃 Today 机制 + DSH 清杂项）· 2026-12-06

总时长约 **3 小时，软停**：到点时，正在做的那一项**做完**（过绿灯门、commit、push）再停，不再开新项；没开始的写进报告。软停最多延长 45 分钟，超出则停在最后一个绿点。

v2 相对 v1 的变化：
- cc 的主线从"长尾修补"改成**补齐 Today 机制**：
  - 记忆（重中之重）
  - 上下文与压缩
  - 判断与分类
  - 回路与心跳
- DSH 接手 v1 里 cc 的长尾回归，另外负责新后端事件的前端展示。

## 0. 全局约束（两边都遵守）

**分支与发布**
- 只推 `claude/serene-dijkstra-vb1n9x`。
- 不开 PR，不上线。

**不碰的范围**
- 时间、时区、位置（已后置，交 DSH）。
- 计费。
- KEY.zip 里的密钥。
- 新依赖。只学开源项目的思路，不引入包。

**拍板规则**
- 产品决策（默认开关、对用户可见的行为变化）只记录，写进报告的「待你定」，不自己拍板。

**绿灯门**：每做完一个单元跑一遍，全过才 commit，commit 后立刻 push。

| 命令 | 通过标准 |
|---|---|
| `npm run test:p5` | 全过（当前 3139 过 + 1 跳过） |
| `node --test server/tomorrow/archtest/*.test.mjs` | 16/16 |
| `node scripts/p5-isolation-check.mjs` | `unchanged: true` |
| `node scripts/tck-scenarios.mjs` | 0 issues |

- 新增测试一律登记进 p5 清单（`node scripts/update-p5-manifest.cjs N`）。
- 新增文件要在 `fiveLayers.mjs` 里登记。

**熔断**
- 同一处修两次还红：回滚这处，记入报告，换下一项。
- 单项超过时限：停在最后一个绿点，换下一项（3 小时到点时例外：按软停规则把当前项做完）。

**报告**
- 位置：`docs/deliveries/AUTO-RUN-20261206-<cc|dsh>.md`，中文。
- 内容：每项的「Today 依据 → 我方现状 → 改了什么 → 证据」。
- 末尾必须有「大白话总结」。

## 1. 全局审视：Today 机制 vs 我方（开跑前已做的取证）

**依据来源**：`docs/research/today-original-20261205/`，主要是 `orig-13.md` 的记忆五条权威定义、`forensic-rest.md`、`orig-L5.md`、`audit-链路1/2.md`。我方现状取自代码 grep。

| 维度 | Today 机制（依据） | 我方现状（取证） | 差距 |
|---|---|---|---|
| 记忆·存储 | Markdown 外存，带 runId + sha256 可追溯；双向：关于你 / 关于 Spark（orig-13 §272-276） | `memory.json` 加版本历史（`memory.js` 的 appendMemoryVersion）；有 `renderMemoryMarkdown`；`inject.js` 常驻「关于 AI 自己」最多 8 条 | 小 |
| 记忆·构建 | `build_up_memory` 是**独立任务**，可单独调度、失败、重试；带 lookbackDays / 窗口 / truncated（orig-13 §74,104,110） | 有 nightlyRunner + nightlyRebuild（refresh / compress / expire 都会执行）；`build_up_memory`、`lookbackDays` **0 命中**，构建批次没有任务化的元数据 | **中** |
| 记忆·注入 | 每轮按 full / lean 注入，超限降级并**记 fallback**，超上限标 truncated（orig-13 §122-138） | `inject.js` 已有 full / lean 两套和 truncated；`promptChars`、`systemPromptUsed` **0 命中**，降级是否被记录待核 | 小到中 |
| 记忆·可见 | 「记忆已更新：%s」：对话里每次写入记忆，用户都看得到（spec-L3-L6 §1.6.6） | **0 命中** | **中** |
| 记忆·生命周期 | 三类：当次用完即弃 / 有时效 / 长期；主动遗忘 + 压缩 + 更新；细节逐步降级，需要时再检索（forensic §1223-1231） | 有 expiresAt、decay、heat、tier；三类生命周期**没有显式分级**；压缩时多出的条目是并进主条目，没有「降级为可检索细节」 | **中** |
| 上下文·压缩 | 历史以**摘要**形式进上下文（forensic §2212），不靠硬裁剪 | `chat/turn.js` 只取最近 10 条；`fitChatContext` 从旧往新整轮裁掉；**没有滚动摘要**，被裁掉的旧轮直接丢了 | **大** |
| 判断·路由 | 三路 fast / queue / refuse，每条带 reasonCode 和 confidence（audit-链路2 #4） | 结构同构；**confidence 没入库**（audit-链路1 #6） | 小 |
| 判断·投递 9 态 | 9 态：push / no_delivery / deferred_dnd / suppressed / …（orig-L5） | 同一个四态决策**两处映射不一致**：mapDecisionToState 和 feedToDeliveryState（orig-L5 D1） | **中**（自相矛盾） |
| 回路·四时间尺度 | 秒级判断 / 分钟级打捆 / 天级调阈 / 夜间重建（orig-13 §71）；连接 30 秒心跳 | 快回路 judge、中回路 midLoop、慢回路 slowLoop、夜间 nightlyCheck 都在；`server.js` 起了 7 个以上定时 tick，部分默认关（ROUTINES_TICK、TASK_REAPER_TICK）；**没有统一的回路台账**：哪条回路活着、上次什么时候跑、失败了几次，都看不到 | **中** |

**结论**：记忆的骨架已经同构，差在「构建任务化、写入可见、生命周期分级」。真正的大洞是**对话压缩**。判断层有一处自相矛盾要先统一。回路缺一张「心跳台账」。

## 2. cc 自动化任务（难，3 小时，按优先级排）

每项都按「先写 Today 依据和失败用例 → 再改 → 交叉验证」的顺序做。交叉验证 = 单测 + 一条真实服务链路实测。

| # | 单元 | 时限 | 做法 | 验收 |
|---|---|---|---|---|
| **M1** | 对话压缩（大洞） | 45 分钟 | 被 `fitChatContext` 裁掉的旧轮，在轮边界上压成会话级滚动摘要，存进会话、增量更新。注入时放进「前情」段，受预算硬闸约束，超限标 truncated。默认用规则抽取（实体 / 待办 / 决定），**不加模型调用**。有模型时可选润色，并加开关 | 第 1 轮说的事，到第 15 轮还能答对；摘要长度有上限；p5 全绿 |
| **M2** | 记忆构建任务化 | 35 分钟 | 夜间构建每次产出一条 build_up_memory 运行记录，含 runId、lookback 窗口、处理条数、truncated、sha256（记忆 Markdown 快照）。失败可重试且幂等，跟现有 nightlyRunner 接上，不改调度时间（时间问题后置） | 同一个窗口跑两遍结果一样；中途崩溃后补跑一致；快照的 sha 可复算 |
| **M3** | 记忆写入可见 | 20 分钟 | 聊天里每次确认写入、更新、删除记忆，都发一条 `memory.updated` 事件，内容为 `{factId, op, text}`；回复末尾带一行「记忆已更新：…」。前端展示交给 DSH（见 D3） | 说「我对花生过敏」→ 收到事件，回复里有这一行；重复说同一句不重复提示 |
| **M4** | 生命周期三类 + 降级检索 | 30 分钟 | fact 加 lifecycle 字段：`turn` / `timed` / `long`，由类型、时效、重要度推出来。夜间压缩时，多出的细节**降级为只能检索**：不再常驻，但 retrieve 能搜到，不删除 | 降级后常驻段里没有，问到时能搜回；禁忌永远是 long |
| **M5** | 注入降级留痕 | 15 分钟 | 把 full→lean 的降级、promptChars、truncated 写进 chat 观测事件；与 inject 的 stats 统一口径 | 记忆超过 200 条时自动走 lean，并留下记录（对应 forensic「超 200 条必崩」这条 P0） |
| **M6** | 记忆回归评测 | 15 分钟 | 按 Today 官方记忆测试四步写评测：告诉它偏好 → 换新会话 → 不提这件事直接问相关问题 → 查看 / 修改 / 删除这条记忆。放进 `evals/memory/` | 四步全过，登记进 p5 |
| **J1** | 判断层映射统一 | 15 分钟 | mapDecisionToState 和 feedToDeliveryState 合成一张表，只保留一处，加测试锁住 | 同一个决策，两处得到的结果一样 |
| **J2** | 路由 confidence 落库 | 10 分钟 | 加 migration 给路由表补 confidence 列，写入时带上；老数据为 null | 迁移幂等，备份 / 恢复测试照旧全绿 |
| **L1** | 回路心跳台账 | 15 分钟 | 加 loopRegistry：每个 tick（guardian、nightly、brief、pregen、routines、reaper、worker）记录 lastRunAt、lastOk、consecutiveFailures、enabled。管理接口只读（走 L4 helper），不改任何默认开关 | 台账里能看到每条回路的状态；关着的回路标「未启用」，不报错 |
| **Z** | 收尾 | 10 分钟 | 跑一遍完整绿灯门，起真实服务按 M1 / M3 / M6 各实测一遍，写报告 | 报告和「待你定」清单 |

预计「待你定」会出现的问题：
- ROUTINES_TICK / TASK_REAPER_TICK 是否默认开。
- 对话摘要要不要给用户看。
- 「记忆已更新」用弹出提示还是消息内一行。

## 3. DSH 自动化任务（简单 / 重复，3 小时）

DSH 按顺序做，每做完一项跑绿灯门、commit 一次。

| 顺序 | 任务 | 时限 | 验收 |
|---|---|---|---|
| D1 | 15 个读原始请求体的入口统一改用 `parseJsonObject`（原清单 #2） | 40 分钟 | 坏 JSON 一律返回 400，并有测试 |
| D2 | 任务页加取消 / 删除 / 改期（#3） | 40 分钟 | 刷新后状态保持，有截图 |
| D3 | 前端接 cc 的新事件：`memory.updated` 显示「记忆已更新：…」；收到 `task.completed` 刷新列表（#12） | 30 分钟 | 截图前后对比。**cc 的 M3 推上去之后再做**，没推就先跳到 D4 |
| D4 | 推送前判断 isOpenTask 和 snoozed（#4） | 20 分钟 | 已完成、已暂缓的任务不推，有测试 |
| D5 | 长尾回归（v1 里原本属于 cc）：造 40 句口语路由、30 句计划、20 句口头完成。**只记录漏判，不改** `intentRouter.js` / `rules.js` | 40 分钟 | 回放表，漏判清单交 cc |
| D6 | 文案 / 子任务标注（#10、#11）+ 收尾报告 | 20 分钟 | `AUTO-RUN-20261206-dsh.md` |

**DSH 不碰的文件（归 cc）**：
- `server/tomorrow/memory/**`、`memory*.js`、`nightly*.js`
- `chat/**`、`intentRouter.js`、`rules.js`
- `judge/**`、`deliveryStates.js`
- `server/tck/**`

碰到冲突就停手，写进报告。

## 4. 醒来后怎么看
1. 两份报告：`docs/deliveries/AUTO-RUN-20261206-*.md`
2. 报告里的「待你定」清单（只有这里需要你回）
3. 分支上的提交记录：每项一个提交，提交说明以 `M1:`、`J1:` 这样的单元编号开头，方便对照
