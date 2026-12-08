# 全系统机制互补拼接清单（3 轮挖掘汇总 · 达成 today 九成的拼接路线图）

> 原则：从全系统角度（不是局部刀），把开源已有的、我们缺的机制拼接进来——
> agent 本质一样，互补拼接做到极致。

## 一、挖掘来源（3 轮，全部有代码实证）

```
第1轮：loop（agent 循环）/ 心跳租约 / 时间循环退避
第2轮：workflow 编排 / 护栏熔断降级 / 状态机可观测背压缓存限流
第3轮（本清单）：汇总成全系统拼接
开源对照：OpenAI Agents SDK / OpenBot×2 / DSH / nanoMuse / MemoryOS / hermes
```

## 二、全系统拼接清单（P0/P1/P2 分级 + 对应刀 + 来源）

### P0（真 bug / 最痛——先拼）

| # | 机制缺口 | 对应刀 | 来源（开源机制） | 现状实证 | 拼接动作 |
|---|---|---|---|---|---|
| 1 | **例程无驱动**（建了例程到点不跑） | 横向·任务执行 | OpenBot 定时调度 | tickRoutines 只有 HTTP 端点，server 无定时器 fetch——循环只活在单测 | 挂 60s 轮询 |
| 2 | **熔断器缺失**（模型挂了硬扛超时） | ⑩运维 | OpenAI/CopilotKit 熔断 | realErrors 只计数不消费；无阈值/冷却/半开 | 接 circuit breaker |
| 3 | **retryPolicy 写好未接线** | ⑩运维 | OpenAI retry | retryPolicy.js（429/502/503/504、3 次、0.5/1.5/3s）已写好 | 接线（一行） |
| 4 | **agent 循环无 max_turns+工具回填** | ②判断/聊天 | OpenAI 循环 3 规则+max_turns / hermes 回填重跑 | 锁死"decision→工具→单次 follow-up"，多步工具链（查天气→建提醒）做不了 | 回填重跑+max_turns≈3 |

### P1（可靠性——拼上后"稳"）

| # | 机制缺口 | 对应刀 | 来源 | 拼接动作 |
|---|---|---|---|---|
| 5 | 租约 reaper 看门狗（僵尸任务） | 横向·任务 | OpenBot lease | 60s tick 扫过期 running→回 queued |
| 6 | claimQueued attempt 上限闸（无限重认领） | 横向·任务 | OpenBot attempt cap | 认领计数上限 |
| 7 | 指数退避（固定→指数+jitter） | 横向·任务 | OpenAI retry-fallback | 退避策略升级 |
| 8 | 状态机 5 态转移矩阵+封任意 status 补丁口 | 横向·任务 | OpenAI sessions | 转移矩阵+封 update 补丁 |
| 9 | trace 查询 API（排障：operationId→流水链断裂） | ⑩运维 | DSH 事件溯源/OpenAI tracing | 加 trace 查询路由（数据全在） |
| 10 | queued 积压上限（无背压） | 横向·任务 | OpenBot work_items | 水位上限显式拒绝 |
| 11 | 前缀缓存（提示词缓存） | ⑩运维 | DSH/各家 prefix cache | 照抄前缀缓存 |
| 12 | SSE 心跳帧（连接保活） | 聊天 | nanoMuse 心跳 | 15s ping 帧 |

### P2（能力上限——拼上后"强"）

| # | 机制缺口 | 对应刀 | 来源 | 拼接动作 |
|---|---|---|---|---|
| 13 | 闲置触发（按需循环，替代空转轮询） | 横向·任务 | OpenBot 15min 闲置复审 | 闲置事件触发 |
| 14 | 热度自强化（检索命中加热） | ⑤记忆 | MemoryOS 热量晋升 | 访问计数+加热 |
| 15 | workflow DAG（多步任务步骤/依赖/回滚） | 横向·任务 | OpenAI workflow planning/OpenClaw 任务板 DAG | 步骤编排器 |
| 16 | 敏感词扫描 + chat 自由文本输出守卫 | ②判断/聊天 | OpenAI guardrails | 输入/输出护栏 |

## 三、拼接的价值计算（对"九成 today"）

```
P0×4：修真 bug（例程不跑/模型挂硬扛/多步工具链做不了）→ 可靠性 +8%
P1×8：拼上"稳"（僵尸清理/退避/排障/背压/缓存/心跳）→ 运维成熟度 +10%
P2×4：拼上"强"（闲置触发/热度/工作流/护栏）→ 能力上限 +7%
合计：约 +25% 成熟度（62%→87% 的理论上限）
→ 这 16 项拼完，加上之前的 P1 消费面（A3/A2/A1）+ 真实反馈
  = 达成"九成 today"的完整路线
```

## 四、拼接顺序（全系统视角，依赖+风险）

```
第一批（P0 真 bug，半人日级）：1 例程驱动 → 3 retryPolicy 接线 → 4 max_turns+回填 → 2 熔断器
第二批（P1 可靠性）：5-12 八项（多为"数据已有只差接线"，逐项小改）
第三批（P2 能力）：15 workflow DAG 先设计 → 13/14 → 16 护栏
穿插：P1 消费面（A3 审批分级/A2 溯源链/A1 批量确认）
```

## 五、与之前路线的整合（完整版"九成 today"路线）

```
结构层 ✅ 已落地（七刀+蒸馏融入，综合 65%）
  ↓
拼接层 ← 本清单（16 项机制：P0 修 bug→P1 稳→P2 强，+25%）
  ↓
消费层（A3/A2/A1——⑥⑤ 接线）
  ↓
真实层（评估集盲测/真实反馈/开态实测——③②⑥ 的验证）
  ↓
九成 today（62%→65%→87%→九成）
```


## 六、补充挖掘：Basic Memory + Obsidian 生态（2026-12-05）

### 蒸馏结论

**Basic Memory（basicmachines-co，AGPL）**：
- 存储模型：Markdown 文件即记忆真相（SQLite 仅旁路索引）；文件=Entity，内含 Observations（[类别]事实行）+ Relations（wikilink）——人机双写同一文件、Obsidian 零配置
- 检索：FTS+向量 hybrid（max+0.3·min 融合）
- 对照我们：机器侧我们更强（citation/四哈希/CAS/TTL/隔离/rollback），但【人不可读、无导出】——补"可见/可编辑/可导出"（记忆资产化）

**Obsidian 生态（gomaa/dewey/Memory-Like-A-Tree）**：
- gomaa：5 路加权 RRF（稠密/PPR/FTS/图+显著度+ACT-R 激活）+Ebbinghaus 衰减+安全门（凭证筛选/内容净化）
- dewey：vault 即真相源+双向反链+validity 四态+as_of 锚点+信任分层
- MLAT：置信度生命周期（0.7 起点/搜索+0.03/引用+0.08/确认 0.95/分层日衰减 P0 永不 P1 0.004 P2 0.008）+阈值分段+归档精华

### 补充进拼接清单（已对代码核实）

| # | 机制 | 来源 | 拼接到哪 | 价值 |
|---|---|---|---|---|
| 17 | **RRF 混合检索**（向量分路+RRF 只消费排名，certainty 四态作排序乘数+access_count 激活） | gomaa | ⑤记忆（memory.js:179-295 补 FTS5+IDF） | 性价比最高（守"score 不进返回"红线） |
| 18 | **置信度生命周期**（候选/确认补 certainty 演化：确认 0.95/衰减/归档） | MLAT | ⑤记忆（已有 certainty 雏形） | 补候选/确认闭环 |
| 19 | **记忆资产化**（Markdown 导出/人可读/可编辑——factId→permalink） | Basic Memory | ⑤记忆（D2 缺口：可见/可编辑/可导出） | 用户可读可导 |
| 20 | **Ebbinghaus 衰减+ACT-R 激活**（与 MemoryOS 热度互补：检索命中加热） | gomaa/MLAT | ⑤记忆（合并 14 热度） | 记忆越用越准 |
| 21 | **安全门/内容净化**（凭证筛选+XML 封装+5 层净化） | gomaa/dewey | ⑩运维（合并 16 护栏） | 记忆安全 |

### 更新后的拼接总量

```
P0×4（真 bug）+ P1×8（可靠性）+ P2×9（能力，原 4+新 5）= 21 项
理论 +28% 成熟度（62%→90% 上限）
```
