# DSH 接续单 · 手机端与运行稳定性

用户要求停在当前手机账号验证，不再开新批次。以下均为 GitHub 草稿，未合并、未部署。按依赖顺序审阅，每份合并后核对下一份的 base 和 diff，必要时改指 master，再等合并后门禁。不要一次并行合并。

| PR | 重点 | DSH 复验 |
|---|---|---|
| #36 1dc74fac | 模型健康与告警 | 独立进程 mock 402 时模型就绪 503、存活 200，恢复后完成 1 轮、两个检查均 200。生产仅核验正常请求。 |
| #37 9ef8a55b | 守护、告警认领 | 按 CURRENT-STATE-stability.md 在隔离目录演练备份过旧、数据库、磁盘、Nightly 异常，核验告警投递与人工认领。保留既有恢复任务。 |
| #38 6a6c23e9 | Nightly 与手机交互 | CI 已绿。五条明确日程回执和写入通过。P1/P5/P7/P8 定向通过，P8 隔离样例换成规则能抽取的过敏事实。用独立账号跑原句和真实模型，要求 11/11、20/20 及自动任务 LastResult 0。 |
| #39 64e21ddb | 请求层、B1、性能和发布 | 核对 Windows 浏览器与无参数部署自检，真实设备及公网复测。 |
| #40 5b607d99 | U9 与长跑 | 按文档跑足 24h，核查重启、限流、5xx、模型、慢请求、RSS、备份与 DB。无回执的提醒不能算送达。 |
| #41 13125816 | 管理员 MFA | operator 备份后配置独立加密密钥，管理员亲自绑定。已绑定时禁止回退到忽略 MFA 的版本。 |
| gpt/mobile-legacy | 当前收尾 | 旧装配入口改为相对跳转，管理页避免账号模式请求演示会话。CI 新增手机账号门禁。 |

在干净 checkout 执行 node scripts/run-p5.cjs --no-known-failures（清单 4961）、npx tsc --noEmit、npm run build:classic、npm run build、npm run perf:frontend、node scripts/ops/classic-request-guard.mjs、npx playwright install chromium、node scripts/ops/mobile-gate.mjs 和 node scripts/ops/mobile-account-gate.mjs。全量运行期间不要换构建文件或测试清单。当前收尾已验证 build、tsc、36 条定向测试、请求守卫与隔离手机账号门禁。审查每个 PR 的最新 CI，未绿不合并。

账号门禁用临时账号和两份不同归属的文件登记，回读仅 1 条。登录跳转等待 pathname 精确命中，避免提前匹配登录页 next 参数。配置缺码 403、有新恢复码的无效配置 400、重放 403；手机登录二次验证、管理页和旧书签通过。测试材料不得导出。

生产 Windows、真实模型余额、Webhook、任务调度、ACL 与历史副本清理、MFA 本人绑定、24h 观察及回滚演练均待本地执行。外部连接器按用户要求暂缓。未访问生产或真实密钥。
