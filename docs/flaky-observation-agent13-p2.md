# P2 边角批 ① flaky 定位观察报告（agent-13）

日期：2026-12-02（本批修复会话）
基线：HEAD c8713bc，全量 2136/2136，42 组反例，架构 13/13、跨级 24/35。

## 方法

任务要求：连跑全量 5 次（每两次之间等 10 秒）定位 flaky；因本批 5 个修复 agent 并行，
全量跑会互相冲突（临时目录/环境变量/端口），按任务给出的替代路径执行：

> 只跑最可疑的 3 个测试文件各 5 次（每次间隔 10 秒）。

## 最可疑文件的选择依据

1. `server/tomorrow/g10-concurrency.test.mjs` —— 并发/竞态类测试，历史最易抖动；
2. `server/tomorrow/chat-context-provider.test.mjs` —— 模块级 registerHooks + process.env
   注入 + 多轮真实路由调用，且是本 agent 修改面（inject.js 去重影响其动态段）；
3. `lib/rateLimit.test.mjs` —— 时间窗口类限流，依赖真实时钟，时钟敏感测试最易偶发。

## 结果（15/15 通过，零失败）

| 文件 | run1 | run2 | run3 | run4 | run5 |
| --- | --- | --- | --- | --- | --- |
| server/tomorrow/g10-concurrency.test.mjs | ✅ 0.4s | ✅ 0.4s | ✅ 0.4s | ✅ 0.3s | ✅ 0.4s |
| server/tomorrow/chat-context-provider.test.mjs | ✅ 1.5s | ✅ 1.4s | ✅ 1.5s | ✅ 1.4s | ✅ 1.3s |
| lib/rateLimit.test.mjs | ✅ 0.1s | ✅ 0.1s | ✅ 0.1s | ✅ 0.1s | ✅ 0.1s |

## 结论

**未复现 flaky**。3 个最可疑文件连续 5 轮、间隔 10 秒，全部通过且零失败，运行时间稳定
（无一次超时、无一次时间漂移迹象）。未做任何并发隔离修复（不复现 → 只记录）。

## 遗留风险

- 本次只覆盖 3 个候选文件，不是全量；真正的 flaky 若存在于其他文件，需由 DSH 最后统一
  跑全量（`npm run test:p5`）时观察。
- 并行 agent 会话期间共享文件系统：若全量中出现失败，建议先按“临时目录是否独享 /
  环境变量是否串改 / 端口占用”三类排查，再决定是否上互斥。
