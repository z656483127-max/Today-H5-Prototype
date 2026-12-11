# 入口收敛方案（ENTRY-CONSOLIDATION）

> 日期：2026-12-05 · 性质：方案（不改代码）。目标：把"多个入口 + 两套路由面 + 两个服务入口"收敛到一条清晰的主线，且每步可独立验收、可回滚。
> 证据口径：本文件所有现状描述均来自仓库实测（middleware.js / package.json / docker-compose.yml / railway.json / public/* 引用 grep），不编造。

## 一、现状盘点（入口分叉的三处）

### 1. 前端页面入口（public/*.html，15 个文件）

| 文件 | 角色 | 证据 |
|---|---|---|
| `tomorrow.html` | **主应用（唯一认证入口）** | middleware 未认证 302 → /login；登录页 next 指向它；全部前端静态测试基准；TomorrowAPI 只消费 /api/chat、/api/tasks、/api/tomorrow |
| `user-login.html` | 登录页（主入口的必经页） | authn 登录流程 |
| `manage.html` / `batch-feed.html` / `collect-sources.html` / `collect-status.html` / `health-mock.html` / `card-v2-preview.html` / `dev-progress.html` | 管理/批次/采集/预览/进度工具页 | 被主应用与运维使用，middleware 保护名单内 |
| `tomorrow-muse.html` | **展示页（1.5MB 单文件）** | 全仓库零页面链接；独立展示用途（2026-12-11 已归档，见 `docs/archive/tomorrow-muse/README.md`） |
| `today-mindmap.html` / `today-vs.html` / `tomorrow-architecture.html` | 文档型静态页 | 无交互、零链接 |
| `authn.js` / `tomorrow-reactions.js` / `card-v2-renderer.js` / `video-frames.js` | 被引用脚本 | 跟随主入口 |

middleware 的 MUSE_PATHS 保护名单：`/tomorrow.html` `/tomorrow-muse.html` `/collect-sources.html` `/collect-status.html` `/health-mock.html` `/card-v2-preview.html` `/manage.html` `/batch-feed.html`。

> 2026-12-11 更新：`/tomorrow-muse.html` 已按主导决策归档到 `docs/archive/tomorrow-muse/`（不再发布）；middleware 的 MUSE_PATHS、next.config 的 CSP_PAGES、server.js/server-3803.js 的 gzip 分支均已同步移除，旧推送由 `public/sw.js` 回落到主入口。下文该清单保留为 12-05 当时口径。

### 2. 路由面（两套）

| 面 | 内容 | 状态 |
|---|---|---|
| `app/api/tomorrow/**` | 主后端（server/tomorrow 七刀） | 主前端消费的 3 个前缀之一 |
| `app/api/` 顶层 38 个目录（agent / browser / phone / ws / pricing / devices / channels / diaries / mcp-servers / connectors / growth / skills / ongoing-* / user-indicators / …） | today 逆向 / TCK 时代带进来的原版路由面 | 主前端零引用；部分被测试、管理页或服务端互调使用，其余为占位/桩 |

### 3. 服务入口（两个）

| 入口 | 定位 | 漂移风险 |
|---|---|---|
| `server.js` | 3701 custom server（Next + 语音 WS 代理；启动时 `TZ=Asia/Shanghai`） | — |
| `server-3803.js` | "server.js 的部署分支"，由 scripts/ops/sync-demo.ps1 同步到 demo-acceptance | `manage-closeout.test.mjs` 有"轮询块逐字一致"断言，说明历史上漂移过 |
| `scripts/start-demo.cjs` / `next dev -p 3000` | 演示/开发入口 | 另有 docker-compose 3000 端口映射与 server.js 默认 3701 的端口口径差异（待核 Dockerfile CMD） |

## 二、目标态（收敛后的样子）

1. **唯一主入口**：认证后的 `/tomorrow.html`；`user-login.html` 保持为认证前置页。
2. **展示与工具页降为二级**：muse 保留独立访问但页面内挂"展示页（非主应用）"角标；文档型静态页归档到 `public/docs/` 或 README 索引；工具页保持现状（运维需要）。
3. **路由面唯一**：`/api/tomorrow/**` 为唯一后端面；遗留顶层路由进入"冻结清单"（只读占位 → 排期删除），新增路由必须登记（清单门测试）。
4. **服务入口唯一**：`server.js` 为唯一部署入口；`server-3803.js` 的职责合并后删除，或明确降级为"demo-acceptance 专用同步产物"并在部署文档里声明（决策点）。

## 三、分步方案（每步独立验收、可回滚）

### S1 · 入口注册表（纯文档 + 注释，零行为变化）
- 在 `docs/plan/` 建入口注册表：每个 public/*.html、每个 app/api 顶级目录一行（角色 / 引用证据 / 计划处置）。
- 验收：注册表与 grep 证据一致；p5 全绿。

### S2 · 转发与降级路径（兼容外链）
- 旧/易混淆入口加 301/302 转发到主入口或对应工具页（例如文档型静态页 → README 索引页）。
- muse 页内加"展示页"角标（不改变功能）；保留直链可用至少 2 周（降级期）。
- 断链审计：grep 全部内部引用，列出"外部可能引用的链接清单"（cpolar 域名的旧分享链）交主导确认。
- 验收：curl 断言重定向链；p5 全绿（middleware/authn 相关测试必须仍绿）。

### S3 · 路由面清单化 + 清单门
- 生成 `docs/plan/api-route-registry.md`：每个 app/api 路由 = 在用（前端/测试/服务端互调证据）或占位。
- 新增一个"路由登记门"测试（类似 env-registry.test.mjs）：新增路由不登记即红；占位路由标记 deprecated。
- 验收：门测试绿；清单与代码一致。

### S4 · 服务入口收敛
- `server-3803.js`：合并差异回 server.js 或声明为同步产物（决策点）；合并后删除 3803 文件并移除 sync-demo.ps1 的对应步骤。
- 统一端口口径：docker-compose / Dockerfile CMD / railway 与 server.js 默认端口对齐（3701 或 3000 取其一，写进部署文档）。
- 验收：`manage-closeout.test.mjs` 等入口相关测试仍绿；两个入口的启动日志（release 三开关 + storage 口径）一致。

### S5 · 占位清理（按主导排期）
- 依据 S3 清单，删除无引用的占位路由/页面；每项删除附引用证据与冻结期。
- 验收：删除后 p5 全绿；清单门无红。

## 四、降级与回滚

- 转发保留期：S2 的 301/302 至少保留 2 周，且转发目标固定（不回链）。
- 回滚：每步为独立提交；回滚 = revert 该步提交，p5 复绿即可。
- 风险点：middleware MUSE_PATHS 的任何变更必须先过 authn 相关冻结测试；muse 可能有仓库外的分享链接（零内部链接但外部未知），删除前必须主导确认。

## 五、给主导的决策点

1. muse 展示页去留：保留独立访问 / 归档 / 删除（建议先挂角标观察）。
2. 遗留路由删除节奏：一次全删 / 分批（建议按"引用证据为零"分批）。
3. server-3803 合并 or 声明专用：合并收益最大但需回归 sync-demo 流程。
4. 统一端口：3701（与 .env.local 注释的"3701 实例"对齐）还是 3000（docker-compose 现映射）。
