# 今日页批次流 UI（任务 #7 / Issue #24，2026-12-04）

## 一、范围

后端批次流已上线（master 3af2061，`GET /api/tomorrow/feed/batches?limit=5`，需 `FEED_BATCHES=1`）。
本批做**独立验证页** `public/batch-feed.html`（不进 tomorrow.html；进主页面留待下一轮有限授权）：
按服务端日期批次分组渲染，卡片直接复用 `card-v2-renderer.js` 的 `renderEnvelope({card, taskVersion})`。

## 二、改动

| 文件 | 变更 |
|---|---|
| `public/batch-feed.html` | 新增批次流页面（HTML/CSS/JS 单文件，无外部依赖） |
| `middleware.js` | `MUSE_PATHS` 追加 `/batch-feed.html`（与 preview/manage 同口径：白名单只关页面重写，登录保护仍在 `SCOPED_APIS`/page protection 中生效） |

页面结构（组件块注释 + `[开始]/[结束]` 标记、单一数据流 state → render，事件 → load）：

1. **顶部批次流**：`GET /api/tomorrow/feed/batches?limit=5`；按 `batches[]` 分组，`label` 直接取服务端值（今天/昨天/更早/日期待确认/未来），日期头另显示 `dayKey`（Asia/Shanghai 口径格式化为“12月4日 周五”）与张数。
2. **每批卡片**：`items[]` 逐项 `CardV2Renderer.renderEnvelope({card:item.card, taskVersion:item.taskVersion}, {hostSlots:{}, hostContext:{taskId:item.id,onFeedback}})`；`taskVersion` 是权威任务版本，`suppressed:true` 防御性跳过；卡片内反馈走上一轮 manage API 接线，`onFeedback` 弹轻提示。
3. **每批“加载更多”**：`batch.hasMore` 时显示；点击拉 `nextCursor`，新页按 `dayKey` 合并进既有批次（同批追加 items、刷新 hasMore）；追加后按钮按新状态更新。另在“顶层 hasMore 且无任何批次 hasMore”（下一批是更早日期）时底部显示“加载更早批次”，避免分页断头。
4. **空态**：无批次时显示“今天还没有卡片，聊聊吧”+“去聊聊”（回 `/tomorrow.html`）。
5. **409/410**：显示横幅“内容有更新，请刷新后查看最新批次。”+刷新按钮；加载更多时遇到 409 保留已渲染内容只出横幅；首屏 409 不渲染“暂无数据”失败面板（避免重复提示）。
6. **骨架屏/加载态**：首屏与刷新显示骨架屏（隐藏时纠正 `[hidden]` 与组件 display 冲突）；失败显示“暂无数据”+重试；`feed_batches.disabled` 明确提示需 `FEED_BATCHES=1`；401 提示重新登录并可跳转 `/user-login.html?next=/batch-feed.html`。
7. **纪律**：组件注释/设计令牌（优先消费渲染器 `--cv-*`，注入前用同值 fallback 保证骨架屏样式）/apiGet 语义（credentials + X-Requested-With）/单向流/中文/无外部依赖/全文零 `Muse` 字样；轻提示与主题切换（浅色/深色）。
8. **三档响应式**：375 单列、768/1280 批次内两列卡片；页面宽度 1080、8px 网格留白；表格卡与 evidence 复用渲染器视觉。

## 三、验证（Playwright + 真实 API 形状 mock，25 项全过）

| 组 | 用例 | 结果 |
|---|---|---|
| 首屏 | 3 批（今天/昨天/更早）按服务端顺序渲染；6 张卡；标签/日期/张数；meta 展示 serverTime（Asia/Shanghai）与总张数 | ✅ |
| 卡片复用 | 每张卡 `.card-v2` + 标题/正文/evidence/4 反馈按钮；`renderEnvelope` 全量渲染 | ✅ |
| 每批加载更多 | 仅 `hasMore` 批次显示按钮；点击请求带 `cursor`；新页按 dayKey 合并（6→9 张、批次数 3→4），按钮状态更新 | ✅ |
| 更早批次 | 顶层 hasMore 且各批 hasMore=false 时显示“加载更早批次”，点击合并更早日期 | ✅ |
| 409 | 首屏 409 → 横幅“内容有更新”+刷新按钮（无重复失败面板）；加载更多 409 → 保留内容 + 横幅；刷新后恢复 | ✅ |
| 空态 | batches=[] → “今天还没有卡片，聊聊吧”+去聊聊（href=/tomorrow.html） | ✅ |
| 失败/禁用/鉴权 | 503 → “暂无数据”+重试可恢复；404 feed_batches.disabled → 明确提示 FEED_BATCHES=1；401 → 重新登录入口 | ✅ |
| 骨架屏 | 延迟响应时骨架可见，完成后隐藏（含 `[hidden]` 样式修正） | ✅ |
| 主题 | 深色/浅色切换，卡片与页面同步（渲染器令牌） | ✅ |
| 响应式 | 375/768/1280 无横向溢出（scrollWidth=375/768/1280，overflowEls=[]），1/2/2 列 | ✅ |
| 纪律 | 0 external refs、0 Muse 字样、inline JS `node --check`、0 console error | ✅ |

证据截图（`C:\todaycap\shots\`）：
`batch-feed-1280.png`、`batch-feed-768.png`、`batch-feed-375.png`、`batch-feed-375-dark.png`、`batch-feed-409-1280.png`、`batch-feed-empty-1280.png`。

## 四、未做 / 边界

- 未与真实 `FEED_BATCHES=1` 服务联调（按分工由 DSH/lead 实机验收）；本批用与后端 route/service 同形状的 mock 数据验证（含 dayKey/label/items/card/taskVersion/count/hasMore/nextCursor/serverTime 与 409/410/404 code）。
- 未改 tomorrow.html、未改后端路由；登录态下 middleware 的页面保护沿用现有账号模式（`/batch-feed.html` 只加入 MUSE 页面重写白名单，`/api/tomorrow/feed/batches` 走既有 `feed` SCOPED_API）。
- 未做卡片以外的宿主 chrome 集成（进 today 页批次流下一轮）。
