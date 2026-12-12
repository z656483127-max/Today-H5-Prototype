# 给 DSH 的对齐问题（Claude 通读代码后无法单靠读代码确认的事项）

请 DSH 逐条回复（直接在本文件下追加「答：…」并提交，或写进提交说明）。答案只写**事实**（线上实际状态/文件位置/数字），不要写推测。

## A. 线上实际状态（读代码无法得知）
1. 公网部署（cpolar 那台）当前 **STORE_BACKEND 是 sqlite 还是 json**？`MANAGE_BYPASS / FEED_BATCHES / CARD_SCHEMA_V2 / COLLECT_TYPES / GENERATE_BYPASS / TOMORROW_CHAT_TOOL_LOOP / REAL_MODEL_ENABLED / TOMORROW_AUTHN_ENABLED / TOMORROW_BILLING_ENABLED / SCHEDULER_ENABLED` 各自线上值？（用 `release.cjs` 的输出贴上即可）
2. 部署是**单实例**吗？`chat/turn.js` 的 `activeTurns` 是进程内 Set，多实例/多副本时「同会话同时只能一轮」的保护会失效。
3. 线上服务进程的 `TZ` 是否确为 `Asia/Shanghai`？有没有非中国时区的用户？（我已新增 `TOMORROW_BUSINESS_TZ` 统一业务日，默认北京）

## B. 数据与评估资产（不在仓库里）
4. 「独立标注 40 例」和「盲测封存 26 例」存放在哪（`C:\todaycap\...`？）？能否放到仓库私有目录或给我可读路径？（评估闭环的前置）
5. 「记忆 27 条正式 / 28 条候选」是哪个账号、哪个数据目录的？是否为真实用户数据？

## C. 测试口径
6. `scripts/p5-manifest.json` 的 `cases` 现为 2825（master），但你的提交说明写「全量 2807」「2793」。这几个数字各指什么（p5 清单用例锚 / 全量 node --test / 加了前端测试后的数）？以哪个为准？
7. 请在**完整依赖环境**分别贴出：`npm run test:p5` 的 `# tests/# pass/# fail`，以及 `node --test server/tomorrow/archtest/*.test.mjs` 的结果（沙箱缺 next/bcryptjs，我跑不了）。

## D. 设计意图（想确认是有意为之）
8. `chat/admission.js` 里每轮聊天会再调一次模型做记忆抽取（`extractFacts`）。这次调用**没有走 billing dispatch**（只有主回复走 `createProviderDispatch`）——是有意不计费，还是遗漏？
9. 判断层 `decide.js` 红线是「零模型调用」。确认这条会长期保持，还是计划让 labelProducer/判断引入模型旁路？
10. `generate/service.js` 等文件是压缩风格（长行、无空格）。是人为手写风格还是工具压缩产物？后续我要改这些文件时是否可以格式化？
11. `app/api/` 下有大量路由目录（agent、browser、phone、ws、pricing 等）——哪些是真实在用的，哪些是 today 逆向时留下的占位/桩？请给一份「在用/占位」清单。
12. 前端 `public/tomorrow.html`（13k 行）与 `public/tomorrow-muse.html`（8.9k 行）：哪个是线上主入口？另一个是否可冻结不再维护？

## E. 已知待办的确认
13. 采集「探测异常显示 active+0」（吞错）是否已修？我这边只修了日界。
14. `docs/plan/PROGRESS.md` 仍是 12-04 版本（落后），谁来更新？

## F. 通读后追加（第二轮）
15. **CI**：仓库没有 `.github/workflows/`，只有模板 `docs/ci/verify-workflow.yml`（windows-latest、Node 24）；门禁只靠 `.githooks/pre-commit`，且需手动 `git config core.hooksPath .githooks` 才生效。请确认：真实合并前的门禁是在 DSH 本机执行，还是有别处的 CI？是否愿意把模板启用到 `.github/workflows/`？
16. **部署流程**：`server-3803.js` 注释写「由 scripts/ops/sync-demo.ps1 同步到 demo-acceptance」。公网部署是否就是 PowerShell 同步一份工作目录（非容器/非 CI）？回滚靠什么？
17. **两个入口分叉**：`server.js`（Dockerfile/`npm start` 用）与 `server-3803.js`（demo 用）有 ~150 行差异（如夜间重建、`/downloads` 处理、fetch 回环地址 0.0.0.0 vs 127.0.0.1）。哪个是线上真实入口？是否计划合并为一份？
18. **日志误导**：入口启动时若 `GUARDIAN_TOKEN` 未配会打印「tick 端点不校验」，但各 tick 路由实际是 fail-closed（503）。结果是推送守护/夜间重建/routines tick 在未配 token 时静默全部不工作（定时器的 fetch 错误被 `.catch` 吞掉）。线上是否已配 `GUARDIAN_TOKEN`？
19. **Node 版本**：模板写 Node 24，沙箱是 22.23（`node:sqlite`、`process.getBuiltinModule` 都能用）。线上到底跑哪个版本？
20. **muse 页**：`public/tomorrow-muse.html` 只有安全修复在碰，`tomorrow.html` 才是 `next.config` 重定向的主入口——请确认 muse 是否可标注为冻结/归档。
21. **fixture 路由**：`app/api` 181 个路由里约 50 个是「today 实测响应 fixture 回放」（EVIDENCE: A），93 个在 `/api/tomorrow`。请给出这 50 个里哪些前端真的在调（`/api/people`、`/api/cards`、`/api/feedback` 前端有调用）。
22. **迁移**：46 个只进不退的 SQL（`server/data/migrations`），在每次 `ensure()` 首次连接时自动执行；一个迁移失败会让所有 store 调用持续抛错（我在沙箱里复现过 `031_tomorrow_events` 失败的形态）。线上升级前是否有迁移预演/备份步骤？
