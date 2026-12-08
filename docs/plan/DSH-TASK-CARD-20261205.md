# DSH 任务卡（2026-12-05）· 主导：Claude｜执行：DSH

分工：架构/判断/验收由 Claude 主导；DSH 只做**小而可量化**的工程活。每张卡一个提交，验收不过不合并。
通用纪律：基线 = 分支 `claude/serene-dijkstra-vb1n9x` 最新（含 master b8af518）；新测试登记 `package.json` 的 `p5TestFiles` 并 `node scripts/update-p5-manifest.cjs <用例数>`（用例数 = 现 manifest 的 cases + 新增数）；冻结反例不得改；诚实回报（做了什么/验证了什么/没验证什么）。

## 卡 D1 · 前端消费 `handoff` 事件
- 改动：`public/tomorrow.html` SSE 消费处识别 `handoff`，在该轮气泡显示轻提示「已交接给 <to 中文名>」（tasks.create=任务助手 / documents.generate=文档助手 / memory.append=记忆助手 / chat.plain=普通聊天）。
- 事件字段：`{from,to,routeId,hop,maxHops,via,stampedAt,status,round}`。
- 验收（量化）：新增静态测试 ≥4 例（识别事件 / 四个目标文案 / 幂等不重复挂 / 既有 loop.* 与 message.delta 分支零回退）；`lib/chat-loop-ui.test.mjs` 不改且仍绿。

## 卡 D2 · 前端展示 `route.failed` 回执
- 事件字段：`{target:null,hop,maxHops,via,status:'refused',routeId,reasonCode,reason,message}`；reasonCode ∈ ak7-hop-limit-exceeded / ak7-handoff-loop / ak7-handoff-unknown-target。
- 改动：该轮气泡挂「路由已停止（原因码）」样式；文本仍由 message.delta 显示，不得重复渲染 message。
- 验收：静态测试 ≥3 例（三个 reasonCode 各一 / 不重复渲染 / 无该事件时零变化）。

## 卡 D3 · 环境变量台账核实
- 范围：`docs/env-registry.json` 中 `default:"unverified"` 的 19 个开关（BRIEF_JOBS CLASSIFY_BYPASS COLLECT_TYPES FEATURE_BYPASS FITTED_PIPELINE GENERATE_BYPASS GENERATE_USE_DEFAULT LABEL_PRODUCER_ENABLED MANAGE_JSON_ISOLATED_TEST MEMORY_FTS P5_ENABLED P5_LLM P5_SESSION_ALLOW_INSECURE ROUTINES_TICK STORE_PROFILE TASK_REAPER_TICK TOMORROW_AUTHN_ALLOW_HTTP_LAN TOMORROW_AUTHN_ALLOW_HTTP_LOOPBACK TOMORROW_CANDIDATE_PIPELINE_ENABLED）。
- 做法：读代码确认真实默认（'0'/'1'），补 `description`，`documented:true`。
- 验收：`unverified` 计数 = 0；`server/tomorrow/env-registry.test.mjs` 仍绿；不得改任何源码。
- 次要：复核自动分类（category）有无明显错归，列出并改正，改动清单写进提交信息。

## 卡 D4 · 补 description
- 范围：registry 里 `documented:false` 的其余变量（约 100 项），按 category 分批，每批一个提交。
- 验收：`documented:false` 数量单调下降；密钥项 default 必须仍为 null。

## 卡 D5 · 完整环境全量回归（阻塞项，请优先）
- 在有 `node_modules` 的环境跑 `npm run test:p5`，贴出 `# tests/# pass/# fail`。
- 同时单独跑 `node --test server/tomorrow/archtest/*.test.mjs`（沙箱缺 next 跑不了），贴出结果；这是分层结论的官方依据。
- 验收：fail = 0；若非 0，贴出失败名单，我来判定是否与本分支改动有关（沙箱基线 160 个失败均为缺依赖，须在完整环境复核为 0）。

## 不要碰
`server/tomorrow/taskWorker.js`、`server/tomorrow/chat/reply.js`、`server/tomorrow/intentRouter.js`、`lib/llm.js`（后端主线由 Claude 维护）；任何已有测试文件的断言。

## 卡 D6 · 采集探测吞错（E13）
- 位置：`server/tomorrow/collect/h5Sources.js` 的 `safeCount`：task/calendar 读面抛错被吞，仍报 `status:'active', itemCountToday:0`。
- 改动：读面抛错 → 该源 `status:'unavailable'` + `note:<错误信息>`（owner/cal 本就为空时已是 unavailable，保持）；不得影响五个 readers 源的既有分支。
- 验收：在 `h5-source-counts.test.mjs`（或新文件）加 ≥2 例：task 读面抛错→unavailable+note；calendar 同理；既有用例全绿。

## 卡 D7 · 合并后收口验证（Claude 合并 master 后立即做）
- 在完整环境跑 `npm run test:p5` 与 `node --test server/tomorrow/archtest/*.test.mjs`，贴数字。
- 重算 manifest：以真实通过数为准运行 `node scripts/update-p5-manifest.cjs <数>`（Claude 沙箱计数法比完整环境多算约 18，必须以完整环境为准）。
- 验收：test:p5 fail=0；archtest 全绿（Claude 已修 businessDay.js 归层与 atlas.js 证据行，若仍红请贴红项）。
