# 工作台 e2e 归档（workspace-freeze-20261215）

> 2026-12-15 B0：工作台（`/tomorrow/workspace`，原 `app/tomorrow/workspace`）冻结归档，相关 e2e 一并从 `e2e/` 移入本目录。

- **归档 spec（23）**：`access`、`agent-tasks`、`business`、`chat-management`、`check-in`、`daily-cards`、`discover`、`export`、`focus`、`history`、`memory-controls`、`memory`、`monitor`、`performance`、`persona`、`plan`、`preferences`、`quality`、`relations`、`reschedule`、`task-actions`、`voice`、`workspace`（均为 `*.spec.cjs`）。
  - 其中 `check-in` / `daily-cards` / `discover` / `export` / `memory-controls` 本身不含 `/tomorrow/workspace`，但经 `p0-open.cjs` 的 `open()` 进入工作台，因此一并归档。
- **归档 helper（2）**：`dialogs.cjs`（工作台 DialogProvider 对话辅助）、`p0-open.cjs`（`page.goto('/tomorrow/workspace')`）。
- **保留在活跃 `e2e/`**：`tomorrow.spec.cjs`（经典版 `/tomorrow.html` 验收）、`system.spec.cjs`（共享 `components/tomorrow/design/**` 组件测试）、`local-model.cjs`（`tomorrow.spec.cjs` 的本机模型替身）、`README.md`。
- **路径调整**（归档时同步改，避免悬空引用）：
  - 归档 spec / `p0-open.cjs` 的 `require('./local.json')` → `require('../../../e2e/local.json')`（仍读 `e2e/local.json`；该文件本地创建、忽略提交）。
  - `monitor.spec.cjs` 的 esbuild 入口 → `path.resolve(__dirname, '../metrics.ts')`（归档工作台 `metrics.ts`）。
  - `quality.spec.cjs` 的 esbuild 入口 → `path.resolve(__dirname, '../stream.ts')`（归档工作台 `stream.ts`）。
- **不会自动运行**：`playwright.config.cjs` 的 `testDir` 是 `./e2e`，本目录不在其中；`npx playwright test --list` 只列出保留的 `system.spec.cjs` 与 `tomorrow.spec.cjs`。
- **恢复**：见 `archive/workspace-20261215/README-ARCHIVE.md`；把本目录 spec/helper 移回 `e2e/` 并把上述路径改回（`./local.json`、`../app/tomorrow/workspace/metrics.ts`、`../app/tomorrow/workspace/stream.ts`）。

以下为冻结时（2026-12-15）`e2e/README.md` 原文，保留作历史参考；其中命令、路径、首载预算与监控协议均针对工作台，已不适用于当前活跃 e2e。

---

运行 npm ci 和 npx playwright install chromium。在本目录创建忽略提交的 local.json，填入 {"account":"测试账号","password":"测试密码"}，可选 chromium 指定浏览器绝对路径。CI 从密钥文件挂载此文件。启动已启用登录、模型、文档实体、旁聊记忆的 127.0.0.1:3803，运行 npm run e2e。

### 隔离验收环境的 429 排查

先查看响应中的错误码，区分端点限流（RATE_LIMIT_MAX，默认每分钟 120）、聊天频控（TOMORROW_CHAT_RATE_MAX，默认每分钟 20 轮）和每日令牌预算（TOMORROW_CHAT_DAILY_TOKEN_BUDGET，默认 5000000）。优先等待窗口恢复或分批运行。仅在独立、限本机访问的验收实例中，按已批准的成本预算调整启动参数，例如 RATE_LIMIT_MAX=1000、TOMORROW_CHAT_RATE_MAX=0（关闭聊天频控）、TOMORROW_CHAT_DAILY_TOKEN_BUDGET=10000000。重启生效，验收结束恢复默认。勿用于生产或共享服务，勿清零用量。

只用隔离测试账号和空白数据快照，每轮前重置以免过往提案记忆干扰。测试会写入会话、记忆和产物，消耗模型额度，并软删除自建文档。旧版以聊天为首页，登录后显式点击明天。文档提示带唯一标题和 ID，避免误改其他文档。任务对比受接口最近 50 条上限约束。

## 工作台验收

通过经典版「我的 → 新版工作台」进入 /tomorrow/workspace。经典版仍是默认入口，回滚只需停止使用新入口。文档测试会创建 DOCX、写入第二版、恢复第一版为第三版、校验产物相同，再删除测试文档。quality.spec 的对话回放明确拦截模型请求，仅验证界面渲染。tomorrow.spec 的五条验收必须连接启用了真实模型的隔离环境。

- npm run e2e -- system.spec 验证组件
- npm run e2e -- workspace.spec 验证工作台
- npm run e2e -- quality.spec 验证窄屏、流式解析、双轨和监控
- npx tsc --noEmit 检查流解析和监控类型
- npm run build 输出工作台首载 JS，比较 /tomorrow/workspace 的 First Load JS 列

新版对话通过「历史消息」按需读取当前会话，每页 20 条。任务列表和项目看板支持改时间与清除截止时间。全双工语音、TCK、夜间流程和管理工具沿用经典版。监控只在浏览器会话中记录 tm.metric.load（挂载时刻）、lcp、input（首输入延迟）和 failure（错误次数），单位为毫秒或次数。可订阅 window 的 tomorrow:metric 事件读取 detail.type 和 detail.value，不发送账号、对话内容和异常栈。无远程告警接收端。

## 生成配额与历史消息

可在 local.json 顶层增加 "generation": {"account":"独立生成验收账号","password":"测试密码"}。仅 PPT 和聊天修订文档使用该账号，未配置时沿用默认账号。请使用隔离数据。配额耗尽仍判失败，不清零计数。日常前端回归可运行 npm run e2e -- persona.spec preferences.spec memory.spec reschedule.spec history.spec quality.spec voice.spec workspace.spec system.spec，避开真实模型生成。完整验收仍运行 npm run e2e。

历史窗口沿用经典版的 GET /api/tomorrow/messages，首请求传 conversationId 和 limit。响应的下页游标在 nextCursor，下一次请求的参数名是 cursor，例如 cursor=577:573。接口不可用可重试或关闭，历史文本不写入本地存储。

## 今日计划与复盘

运行 `npm run e2e -- business.spec` 验证局部更新、冲突提示、打卡撤销、项目归档、复盘确认和未保存提示。用例拦截业务接口，不调用真实模型。真实链路请使用隔离账号。

- 在当前周新建一条日程，核对 events 列表、stats/weekly 的 scorecard.scheduleCount 和 heatmap 对应日期。复盘应同时计入工作台日程和旧日历历史。
- 生成周报后把同一周的日程移到另一天，验证报告标记 stale，普通生成会更新日期。手动确认重新生成（force=true）可能消耗模型额度。

## 信息流与洞察板

运行 `npm run e2e -- focus.spec`。两条窄屏测试拦截业务接口，覆盖当前推荐筛选、来源、原因码、反馈撤回失败重试、洞察按需读取、回应回读、归档确认及取消。

真实链路使用独立账号和合成任务、洞察记录。分别提交有用、忽略、不感兴趣，核对 feed?view=today 返回的 feedbackItems 与撤回后的状态。洞察选择“先放着”应可回读，选择“不是”前先确认该条为测试数据。永久归档（“不是”）已由后端读取层在默认 GET 中过滤：grid、muse、counts、ignored 都不再返回该条（响应结构不变）；“先放着”和“没反应”未归档，仍按原契约返回。经典版仍将“不是”和“没反应”都标为 rejected，这是既有显示口径，验收时注意区分。若将来需要“历史归档”视图，应另加显式参数或端点，不混进默认返回。

反馈写入失败（404/400/409/503）不得产生学习/刹车信号：动力学事件只在“写入成功且确为新增记录”后发布，重复提交同一 feedbackId 或重放 reaction 不重复计数。

## 卡片踩评、提醒时机与助手能力

运行 `npm run e2e -- focus.spec`，其中两条新增窄屏用例覆盖踩评回读、时机反馈失败重试与改选、能力列表按需检查和错误恢复。

- “没帮助”提交到 feedback（rating=down，helpfulness=no）。feed 的 feedbackItems 不返回 rating 方向，依靠 helpfulness 回显本次踩评。未带该字段的历史评价只提供撤回入口。
- “现在提醒你合适吗”只对当前推荐展示。单独提交到 timing/feedback，按提交时刻评价，使用 card 和任务 ID。先选太早，再改合适，GET 回读同一目标只计一次。该接口返回时段汇总，不提供单卡历史选择。
- 在“我的”展开“助手能力”，对照 capabilities 的 enabled 和 probe.ok。未启用的能力即使检查通过也不能标可用。页面不展示探针原始错误，也不调用能力执行接口。

## 工作台性能基线（2026-12-13）

Next 生产构建 /tomorrow/workspace 首载 JS 改动前后均为 110 kB，预算上限 115.5 kB。我的、文档、对话、记忆、任务和计划区按模块动态加载，复盘只在选中后加载。历史按服务端游标翻页，记忆、文档和信息流每次渲染 20 条。

Linux Chromium，390×844，登录后同一浏览器连续刷新 3 次，记录刷新信息流按钮出现后 750 ms 内最后一个 LCP 样本。前 276/160/196 ms，后 188/68/64 ms。仅作本机观察，缓存和机器负载会影响数字。用 1000 条带版本的合成记忆替换接口响应，从 response.json() 完成到首次列表 DOM 提交后下一帧强制布局，单次 196.5 ms（1000 张）→ 13.1 ms（20 张）。不包含请求等待，不作为线上分位值。performance.spec 验证渲染上限与先筛选后分页，不依赖 CI 机器速度。

## 无障碍检查

- access.spec 在 Chromium 320×700、根字号 200% 下，逐页验证六个导航目标的标题焦点、页面宽度、导航按钮最小 44×44、跳转链接、方向键、弹窗正反向焦点循环及 Escape 后归还焦点。
- system.spec 覆盖表单错误描述、模态对话框、Tabs 和状态通知。preferences.spec 覆盖开关及回读。语音与历史用例继续覆盖对话交互。加载、聊天日志及历史区域提供忙碌状态。
- 浅色正文 #1c1c1e、辅助文字 #585861 在 #f2f2f7 上，深色正文 #fafafa、辅助文字 #ccd1db 在 #202329 上均超过 4.5:1。原生控件、系统高对比度和读屏播报仍需真机复核。

## 工作台运行监控

默认仅在本标签页统计。接收端由 DSH 部署，必须支持登录鉴权、限流、白名单校验和告警分发。确认就绪后在构建环境配置 NEXT_PUBLIC_METRIC_ENDPOINT 为同源绝对路径（如 /api/tomorrow/workspace-metrics，此处仅为示例），重新 build。留空并重新构建可全局关闭。公开变量里不能放密钥、域名或查询参数。我的 → 运行监控可关闭本标签页上报，停用会丢弃尚未发送的批次。

协议为 POST JSON，示例 `{"metrics":[{"type":"lcp","value":1432,"route":"/tomorrow/workspace","ts":1797134400000}]}`。只允许 load、lcp、input（首次输入延迟，非 INP）、failure（计数 1）、slow_lcp（超过 2500 ms）、slow_input（超过 100 ms）。两种慢指标各至多告警一次。值和时间戳为整数毫秒，路由固定，不上传参数、身份、错误详情、内容和回路数据。沿用同源会话，禁止重定向和 Referer。每页最多 60 条，每批最多 10 条，5 秒或页面隐藏时发送，失败不重试。接收端负责聚合、告警去重和通知。

monitor.spec 在独立浏览器脚本中拦截 fetch 检查协议，不向公网发请求。dynamics 的 summary 按账号聚合，events 为系统全局统计，工作台只显示个人信号和回路订阅数。请勿把全局事件数解释为当前用户行为。

## 确定性回归与根入口

账号模式的根路径在运行时转到工作台。未登录仍走原有登录门，演示模式保留 /today，沿用其后续跳转到经典版今日页的规则。两种模式分别启动，不能在共享实例中临时关闭鉴权。

拆解用例检查对应 turn.completed、助手气泡可见和任务 ID 集合不变。旁聊用例在新建旁聊后检查全局记忆的 source 与本次会话 ID 一致，且用户原话包含三项信息，然后切回主聊验证新轮次完成。接口没有公开模型内部上下文，这条浏览器用例证明持久化与主聊正常完成，不声称验证模型逐字复述。真实模型语义质量单独验收。能力“检查未通过”分支使用 mock，时机四项与撤回 404 由 focus.spec 覆盖。

2026-12-13 云端验收记录：Linux、生产构建、Chromium、独立空白 STORE_DATA_DIR 和测试账号库副本，30/30 通过。模型提供方使用本机 HTTP 测试替身，账号、SSE、工具执行、文档版本、下载及记忆持久化使用真实应用链路。Windows 真模型复验另计。演示模式单独启动，实测 / → /today → /tomorrow.html?tab=today → 200。

### 本地模型替身

在隔离数据目录和测试账号库下运行。先启动 `node e2e/local-model.cjs`，另开终端在启动测试服务前设置以下进程变量（PowerShell）。

```powershell
$env:REAL_MODEL_ENABLED='1'
$env:DEEPSEEK_BASE_URL='http://127.0.0.1:3920'
$env:DEEPSEEK_API_KEY='sk-local-fixture'
$env:TOMORROW_CHAT_NATIVE_STREAM='0'
```

按上文启动服务并运行 `npm run e2e`。替身仅在回环地址响应固定题目，保留真实聊天路由、工具执行、存储和浏览器 SSE，仍会消耗本地生成配额。不要连接生产数据。验收模型效果时关闭这两个测试进程，另开干净终端按真实配置重启。

后台任务用例模拟列表、停止和聊天。新建必须由主对话工具派发，任务接口 POST 仅支持 stop。真实验收请核对任务 ID、执行记录、停止后回读及待回答任务的原会话。
