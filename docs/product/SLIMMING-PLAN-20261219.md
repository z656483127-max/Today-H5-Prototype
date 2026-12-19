# 代码轻量化评估与方案（2026-12-19）

> 方法：先量（宏观）→ 再找来源（中观）→ 再到具体文件和判断点（微观），再回到整体排顺序。所有数字可用文末命令复现。
> 原则（与收敛方案同源）：**不重写**；先用新结构替代、评测不变差、再删旧代码（绞杀者模式）。删代码要能证明「没人在用」。

## 一、宏观：有多重

| 量 | 数 |
|---|---|
| 服务端运行代码（server / lib / app，不含测试） | 约 **10.0 万行** |
| 测试代码 | 约 **14.8 万行**（比产品代码还多） |
| 前端经典版脚本（public/js） | 约 2.2 万行 |
| 环境变量 / 其中功能开关 | **306 / 121** 个 |
| 生产开着的开关 / 关着的开关 | 80 / **41** |
| 最大文件 | `chat/reply.js` 2567 行；`execution/calendarKernel.js` 2066 行 |

## 二、中观：重量从哪来（四个来源）

| 来源 | 证据 | 性质 |
|---|---|---|
| **A. 补丁式判断与更正** | `reply.js` 里与「声明 / 更正」相关的行 98 处、12 个 `*Claim / *Correction` 函数；正则：reply.js 15 条、intentRouter 39 条、responsePlan 25 条 | 屎山主体。S1 / S2 收敛后可以整批删 |
| **B. 关着的开关背后的分支** | 41 个开关生产关着，其中代码引用最多的：`MANAGE_BYPASS` 68 处、`GENERATE_BYPASS` 14、`TOMORROW_HABITS` 10、`STORE_PROFILE` 9、`TOMORROW_PLAN_V1` 8… | 每个开关都是两套路径；长期关着的 = 死代码 + 维护负担 |
| **C. 没接进运行链路的模块** | 从全部 300 个路由 / 页面入口 + 自定义服务 + 节拍器沿 import 走，有 **52 个文件、约 7,500 行**走不到 | 部分是脚本工具（正常），部分是半成品或废弃实验 |
| **D. 测试比代码多** | 14.8 万行测试，不少是给 C 类死模块和 B 类关着的分支写的 | 删死代码时一起删，测试数会降，要说明 |

## 三、微观：C 类逐个看（运行链路走不到的主要文件）

| 文件 | 行数 | 谁在引用 | 判定 |
|---|---|---|---|
| `execution/calendarKernel.js` + `operationLedger.js` | 2066 + 452 | 只有测试和迁移脚本 | **日程执行内核，按 AGENTS.md 属于与 DSH 共享的变更，需协调**：要么接上，要么下线 |
| `automationScheduler.js` + `automationDispatchJournal.js` | 58 + 56 | 只有测试 | 未接线的实验，可删 |
| `conversationRouter.js`、`calendarRecording.js`、`runtime/runEvents.js`、`judge/features/legacyBenchmark.js` | 各 50–105 | 只有测试 | 可删 |
| `slowLoop.js` + `readModels/slowLoopSignals.js` | 34 + 42 | 只有测试 | 可删 |
| `restoreVerify.js`、`flagGovernance.js`、`priorityOf.js`、`documents/entityMigration.js` | — | 运维脚本在用 | **保留**（脚本工具） |
| `evals/runner.mjs`、`authn/provision.mjs` | — | CI / 运维 | **保留** |

## 四、方案：按风险从低到高、和收敛同步

| 步 | 做什么 | 减重 | 风险 / 前提 |
|---|---|---|---|
| 1 | 删 C 类里**只有测试引用**的未接线模块（连同它们的测试），逐个列清单 | 约 500–800 行代码 + 对应测试 | 低：运行链路走不到；需你同意测试数下降 |
| 2 | 开关清理：生产长期开着的 → 去掉开关、只留开的分支；长期关着且无计划的 → 删分支 | 预计数千行，开关数大幅下降 | 中：每个开关单独一个提交，P5 + 评测把关 |
| 3 | **S1 打开后删更正正则**：`unbackedActionClaim`、`taskUnbackedClaim`、`taskReceiptCorrection` 等被系统回执替代的那批 | reply.js 预计减 300–500 行 | 依赖 DSH 复跑通过、S1 开 |
| 4 | **S2 切换后删分散的判断**：写入许可、规则链资格、工具开关改读回复计划，删旧判断 | 路由 / reply 的正则显著减少 | 依赖 S2 第 4 步 + 评测 |
| 5 | 拆 `reply.js`：按职责拆成「装配提示」「工具循环」「回执与收尾」三个文件（只搬家不改逻辑） | 单文件 2567 → 约 3×800 | 中：纯搬迁，P5 + archtest 把关 |
| 6 | `calendarKernel` 去留和 DSH 定 | 约 2500 行 | 需协调 |

**每一步的验收都一样**：P5 全绿、archtest 通过、离线普查不变；行为相关的步骤（2–5）再加 DSH 真模型复跑。

## 五、和收敛的关系

轻量化不是另起一摊：**收敛完成的那一刻，就是能删旧代码的那一刻。**S1 打开 → 删一批更正；S2 切换 → 删一批判断；S3 记忆单一事务 → 删双写兼容。所以顺序是：
1. DSH 复跑 PR #98 → 合并 → 开 S1 → 第 3 步。
2. 同时做第 1、2 步（不依赖评测的部分）。
3. S2 第 4 步 → 第 4 步。
4. 第 5、6 步收尾。

## 复现命令

可达性分析脚本思路：用 `server/tomorrow/archtest/importGraph.mjs` 的 `importEdges` 从 `app/**/route|page|layout`、`server.js`、`server/tomorrow/loopScheduler.cjs` 出发遍历。开关统计用 `docs/env-registry.json` × `scripts/ops/runtime-switches.json`。
