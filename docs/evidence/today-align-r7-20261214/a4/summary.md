# A4 动态灵感 / 此刻可做 · API 实测证据（2026-12-14T20:49:39.146Z）

- 运行方式：`authn(account) in-process route GET /api/tomorrow/suggestions`，数据为 `D:\r3tmp\run7\before-data` 的只读副本 `D:\r3tmp\a4-proof-data`（+ authn sqlite 副本；仅副本内改 beta05 测试密码/注入并删除一条任务）。
- 账号：beta05（admin，`own-29f1a908-8be1-4369-844e-5a1c565869ec`），业务日 **2026-12-15**，时区 **Asia/Shanghai**，`version=be38c1ed3cca74c5865887d4`。
- 未登录：HTTP **401** `authn.unauthorized`。
- 登录 GET：HTTP **200**；`Cache-Control: private, no-store`；mode=`live` / personalized=`true` / appropriate=`true` / count=`4`。
- 同数据两次调用：items+version **完全一致**。
- 换一批（exclude 首屏 ids + refresh=1）：与首屏重叠 `[]`。
- 全候选：16 条（live 12 / starter 4；{"task":6,"artifact":2,"memory":4,"starter":4}）；逐条实跑 composerRoute/routeIntent：非法 **0**；旧 6 句/草案体泄漏 **0**。
- sourceRefs：共 12 个引用，回查真实 owner 对象失败 **0**；越权/测试/敏感泄漏 **0**。
- 数据变：注入任务 `a4-proof-injected-task` 后 version `be38c1ed3cca74c5865887d4` → `24ddbf7b714a2e44c4410c01`（changed=true），新任务进入建议=true（离「给豆包预约周末洗澡」还有 2 天，做一条准备时间线）；删除后回到原 version=true。
- 全新空账号（authn 真实账号 `a4-proof-empty-mxnqxfvj`）：HTTP 200，mode=`starter`，count=`4`，personalized=`false`，读不到 beta05 数据=true。

## 首屏建议（默认 limit=4）
1. **离「交季度报告」还有 1 天，做一条准备时间线**  
   - kind/action: `task` / `visual` · reason: 任务「交季度报告」将在 1 天后到期
   - sourceRefs: `[{"type":"task","id":"task-mxk957ci-w5p8","label":"任务·交季度报告"}]`
   - route: composer=`chat` (composer-visual) → intent=`document` / target=`documents.generate` / formatHint=`page`
2. **离「交房租」还有 1 天，做一条准备时间线**  
   - kind/action: `task` / `visual` · reason: 任务「交房租」将在 1 天后到期
   - sourceRefs: `[{"type":"task","id":"task-mxdhcdq9-2tnm","label":"任务·交房租"}]`
   - route: composer=`chat` (composer-visual) → intent=`document` / target=`documents.generate` / formatHint=`page`
3. **离「带豆包去洗澡」还有 4 天，做一条准备时间线**  
   - kind/action: `task` / `visual` · reason: 任务「带豆包去洗澡」将在 4 天后到期
   - sourceRefs: `[{"type":"task","id":"task-mxni1e6k-bjt1","label":"任务·带豆包去洗澡"}]`
   - route: composer=`chat` (composer-visual) → intent=`document` / target=`documents.generate` / formatHint=`page`
4. **《今天的安排》还有 1 处缺口，帮我列个补充清单**  
   - kind/action: `artifact` / `document` · reason: 最近生成的材料《今天的安排》还有 1 处缺口
   - sourceRefs: `[{"type":"artifact","id":"j7ElOxM29C5wOVmVzJvYL6mNRhoUyRtHtnC4OLWl0ZkDHto1fHkIE0MGZCH183ex","label":"材料·今天的安排"}]`
   - route: composer=`chat` (composer-document) → intent=`document` / target=`documents.generate` / formatHint=`docx`

## 换一批（exclude+refresh=1）
- **《今天的安排》还有 2 处缺口，帮我列个补充清单** — 最近生成的材料《今天的安排》还有 2 处缺口 — refs: ["artifact:qAwv4y_fBSLqDQPYXN86UED2Yn055tg7ld5aHP1te83px2b55Tz4MZIfQW-g6fid"]
- **围绕「产品评审」，帮我列个下一步清单** — 来自你记下的「产品评审」 — refs: ["memory:fact-2da7c5aa-f0fe-4212-a7be-1e8630743af0"]
- **「睡觉」已经过期了，帮我理一下接下来先补哪一步？** — 任务「睡觉」已过期，还没办完 — refs: ["task:task-mxkbsr15-ntqa"]
- **围绕「公司年会」，帮我列个下一步清单** — 来自你记下的「公司年会」 — refs: ["memory:fact-068ef597-cb24-4a5c-bbbc-96d1bcbbe131"]

## 空账号诚实起步
- **先记一件今天想做的事** — kind=starter / starter=true / grounded=false / route=chat→chat
- **设个提醒** — kind=starter / starter=true / grounded=false / route=chat→chat
- **我还能做什么** — kind=starter / starter=true / grounded=false / route=chat→chat
- **帮我理一理最近记下的事** — kind=starter / starter=true / grounded=false / route=chat→chat

## 明细
- 完整 JSON：`api-proof.json`（含 routeChecks 逐句、allBatches、dataChange、emptyAccount、sourceRefsCheck）。
- 注：本证据是 API/服务层实测；同一分支后续 commit 追加 S2 主/旁聊快捷、S3 Today 快捷、S5 v4Quick、S7 主输入框 placeholder 的**前端**动态化（不改 API 形状/候选逻辑，本证据继续适用）；并加了与 A1 audit judgeRoute 同口径的类别硬闸；S6 起响应新增 `tips`（状态型 pending/材料缺口 + 情境帮助 attach/nomem，供 v4 动态 TIPS），候选/版本/路由不变，本证据继续适用。前端增量与 TIPS 静态/源码断言见 `test-suggestions-live.txt`（17/17）、`regression-targeted.txt`（25/25）、`static-scan-after.json`（A1 staticScan：violations 0 / tips 0 / exemptionsRejected 0）；未做 S4/S7 余项见设计说明 §10。
