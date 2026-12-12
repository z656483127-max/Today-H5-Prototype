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

- 在当前周新建一条日程，核对 events 列表、stats/weekly 的 scorecard.scheduleCount 和 heatmap 对应日期。当前工作台使用 SQLite，复盘 readEvents 仍读取 calendar.json，已实测新增日程未计入。修复后需同步更新工作台的统计说明。
- 复盘正文包含每日分布和上期对比，当前 statsSignature 只看本期汇总。接通日程后，建议把同一周的日程从周一移到周二，验证报告标记 stale，普通生成会更新日期。当前可手动确认重新生成（force=true），可能消耗模型额度，无法弥补源数据缺失。
