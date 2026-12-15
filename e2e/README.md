# e2e（经典版与共享设计系统）

> **2026-12-15 B0 冻结**：工作台（`/tomorrow/workspace`，原 `app/tomorrow/workspace`）已归档到 `archive/workspace-20261215/`。
> 原 23 个工作台 spec 与 2 个仅它们使用的 helper（`dialogs.cjs`、`p0-open.cjs`）已移到 `archive/workspace-20261215/e2e/`，不在 `playwright.config.cjs` 的 `testDir: './e2e'` 内，**不再由 `npm run e2e` 执行**；归档清单与历史说明见 `archive/workspace-20261215/e2e/README-ARCHIVE.md`。
> 经典版入口仍为 `/tomorrow.html`；旧书签 `/tomorrow/workspace` 仅保留 302 到 `/tomorrow.html`（账号模式未登录先走登录门）。
> 工作台恢复方法见 `archive/workspace-20261215/README-ARCHIVE.md`。

## 当前保留的文件

- `tomorrow.spec.cjs`：经典版 `/tomorrow.html` 的 5 条验收（登录进入明天、拆解步骤不建任务、三页 PPT 生成下载卡、聊天改正文追加 v2、旁聊提案写入全局记忆后主聊完成新一轮）。必须连接启用了真实模型的隔离环境。
- `system.spec.cjs`：`components/tomorrow/design/**` 共享设计系统组件测试（表单错误描述、模态对话框、Tabs、状态通知）。工作台归档后共享设计系统仍保留，故该用例保留。
- `local-model.cjs`：`tomorrow.spec.cjs` 的本机模型替身（非 spec，不被 Playwright 收集）。
- `local.json`（本地创建、忽略提交，不随仓库分发）。

## 准备与运行

1. `npm ci` 和 `npx playwright install chromium`。
2. 在 `e2e/` 创建忽略提交的 `local.json`：
   `{"account":"测试账号","password":"测试密码"}`；可选 `"chromium":"浏览器绝对路径"`；
   `tomorrow.spec.cjs` 的 `@generation` 用例可选 `"generation":{"account":"独立生成验收账号","password":"测试密码"}`。CI 从密钥文件挂载此文件。
3. 启动已启用登录、模型、文档实体、旁聊记忆的 `127.0.0.1:3803`。真实模型验收请使用隔离账号与空白数据。
4. 运行：
   - `npm run e2e` — 只跑 `e2e/` 下保留的用例（`tomorrow.spec.cjs`、`system.spec.cjs`）
   - `npm run e2e -- tomorrow.spec` / `npm run e2e -- system.spec`
   - `npx playwright test --list` — 只查看发现结果，不执行用例
5. 工作台 e2e 已归档，不在此运行；恢复方式见 `archive/workspace-20261215/README-ARCHIVE.md`。

## 数据与隔离

只用隔离测试账号和空白数据快照，每轮前重置以免过往提案记忆干扰。测试会写入会话、记忆和产物，消耗模型额度，并软删除自建文档。旧版以聊天为首页，登录后显式点击明天。真实模型语义质量单独验收；`tomorrow.spec.cjs` 的 `@generation` 用例消耗生成配额，配额耗尽仍判失败，不清零计数。勿连接生产数据或共享实例。

### 隔离验收环境的 429 排查

先查看响应中的错误码，区分端点限流（RATE_LIMIT_MAX，默认每分钟 120）、聊天频控（TOMORROW_CHAT_RATE_MAX，默认每分钟 20 轮）和每日令牌预算（TOMORROW_CHAT_DAILY_TOKEN_BUDGET，默认 5000000）。优先等待窗口恢复或分批运行。仅在独立、限本机访问的验收实例中，按已批准的成本预算调整启动参数，例如 RATE_LIMIT_MAX=1000、TOMORROW_CHAT_RATE_MAX=0（关闭聊天频控）、TOMORROW_CHAT_DAILY_TOKEN_BUDGET=10000000。重启生效，验收结束恢复默认。勿用于生产或共享服务，勿清零用量。

## 经典版验收（tomorrow.spec）

- 登录后进入明天、拆解步骤不创建任务、三页 PPT 生成下载卡、聊天改正文在原文档追加 v2、旁聊提案写入全局记忆后主聊完成新一轮。
- 用例核对 `turn.completed`、助手气泡可见、任务 ID 集合、文档版本与旁聊 `source`，不声称验证模型逐字复述。接口没有公开模型内部上下文，这条浏览器用例证明持久化与主聊正常完成；真实模型语义质量单独验收。
- 根入口：账号模式 `/` 转到 `/tomorrow.html`；演示模式保留 `/today`，经后续跳转进入经典版今日页。两种模式分别启动，不能在共享实例中临时关闭鉴权。
- 2026-12-13 的 30/30 云端验收记录针对已归档工作台（原文见归档 README）；经典版以本目录 `tomorrow.spec.cjs` 为准。

## 本地模型替身

在隔离数据目录和测试账号库下运行。先启动 `node e2e/local-model.cjs`，另开终端在启动测试服务前设置以下进程变量（PowerShell）。

```powershell
$env:REAL_MODEL_ENABLED='1'
$env:DEEPSEEK_BASE_URL='http://127.0.0.1:3920'
$env:DEEPSEEK_API_KEY='sk-local-fixture'
$env:TOMORROW_CHAT_NATIVE_STREAM='0'
```

按上文启动服务并运行 `npm run e2e`。替身仅在回环地址响应固定题目，保留真实聊天路由、工具执行、存储和浏览器 SSE，仍会消耗本地生成配额。不要连接生产数据。验收模型效果时关闭这两个测试进程，另开干净终端按真实配置重启。
