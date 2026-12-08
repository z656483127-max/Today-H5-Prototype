<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Today AI · L5c · API 契约全量清单</title>

</head>

<header>
# L5c · API 契约全量清单

Today AI 1.27.1 · 从客户端代码静态提取的 method + path + security

生成 2026-11-26 01:14:52 CST
契约数 141
唯一路径 129
证据等级 A（代码静态提取）
补 L5b 的路径缺口

</header>

#### 先修正 L5b 的一处判断

L5b 第 16 节写的是「API 路径未拿到 · 这份文件 0 个路径字面量」。

这句话只对 zod 那一个文件成立，对整个工程不成立。

路径不在 zod schema 里，在 api-client 的运行时 和 各业务 chunk 的调用点 里。本册把它们扫出来了。

141完整契约（method+path）
129唯一路径
634全量路径字面量（含静态）
74GET
44POST
9DELETE

## 01提取方法

### 1.1 三种扫描目标

| 风格 | 模式 | 命中 | 来源 | 

| A · OpenAPI 客户端 | `.get({ url:"/v1/xxx", security:[...] })` | 132 | `packages_1bcn7p0fde33f._.js` 为主 | 

| B · 直接 fetch | `fetch("/api/xxx", { method:"PUT" })` | 28 | 业务 chore（today-pages / feature-flags） | 

| C · 封装调用 | `apiFetch("/v1/xxx")` | 0 | — | 

### 1.2 核心发现：api-client 是一个标准 OpenAPI 生成的客户端

```
// 文件：apps/web/.next/server/chunks/ssr/packages_1bcn7p0fde33f._.js  (25,962 B)

let f = createClient(createConfig({
  baseUrl: "https://api.todayai.cn"       // ← 服务端地址
}));

export({
  "Yr": (a) => (a.client ?? f).delete({
      security: [{ scheme:"bearer", type:"http" }],
      url: "/v1/automations/{automationId}",
      ...a
  }),
  "rn": (a) => (a?.client ?? f).delete({
      url: "/v1/channels/default", ...a
  }),
  "KP": (a) => (a?.client ?? f).delete({
      url: "/v1/channels/disconnect", ...a,
      headers: { "Content-Type":"application/json", ...a?.headers }
  }),
  ...
});
```

每个 API 都是这个形状：导出符号 + HTTP 方法 + 路径 + security。 符号名（`Yr`/`rn`/`KP`）是压缩后的方法名，原文不可得。

同时确认了三件事：

① 服务端基址 `https://api.todayai.cn` —— 与 L1 的主进程配置一致

② 认证方式统一为 `bearer` + `http` —— 全局 Bearer Token

③ 这个客户端不做 schema 校验。方法体里只有 url / security / headers，没有 `.parse()` 或 `.safeParse()`

## 02按业务域全量清单

### 2.1 账号与用户（6）

| 方法 | 路径 | 备注 | 

| POST | `/v1/account/otp/send` | 发送验证码 | 

| POST | `/v1/account/otp/verify` | 校验验证码 | 

| POST | `/v1/account/delete/confirm` | 注销账号确认 | 

| GET | `/v1/users/me` | 当前用户 | 

| PATCH | `/v1/users/me` | 更新资料 | 

| GET | `/v1/users/me/protocol-capabilities` | 协议能力 | 

### 2.2 连接器（12）

| 方法 | 路径 | 备注 | 

| GET | `/v1/connectors` | 列表 | 

| GET | `/v1/connectors/{connectorId}` | 单个 | 

| GET | `/v1/connectors/{connectorId}/authorization-notice` | 授权提示 | 

| GET | `/v1/connectors/{connectorId}/credential-form` | 凭证表单 | 

| GET | `/v1/connectors/{connectorId}/oauth/status` | OAuth 状态 | 

| POST | `/v1/connectors/{connectorId}/oauth/start` | 启动 OAuth | 

| POST | `/v1/connectors/{connectorId}/device-connect-event` | 设备连接事件 | 

| PUT | `/v1/connectors/{connectorId}/credentials` | 存凭证 | 

| DELETE | `/v1/connectors/{connectorId}/credentials` | 删凭证 | 

| DELETE | `/v1/connectors/{connectorId}/connection` | 断开 | 

| GET | `/api/integrations/v1/providers` | 服务商列表（BFF） | 

| POST | `/api/integrations/v1/connectors/{connectorId}/authorize` | 授权（BFF） | 

### 2.3 渠道（10）

| 方法 | 路径 | 备注 | 

| GET | `/v1/channels` | 列表 | 

| POST | `/v1/channels/connect` | 连接 | 

| POST | `/v1/channels/default` | 设默认 | 

| DELETE | `/v1/channels/default` | 取消默认 | 

| DELETE | `/v1/channels/disconnect` | 断开 | 

| POST | `/v1/channels/telegram/connect` | Telegram 连接 | 

| POST | `/v1/channels/telegram/redeem` | Telegram 兑换码 | 

| GET | `/v1/channels/telegram/status` | Telegram 状态 | 

| POST | `/v1/channels/wechat/connect` | 微信连接 | 

| GET | `/v1/channels/wechat/status` | 微信状态 | 

### 2.4 对话与消息（7）

| 方法 | 路径 | 备注 | 

| GET | `/v1/conversations/messages` | 消息列表 | 

| GET | `/v1/conversations/messages/{messageId}` | 单条 | 

| GET | `/v1/conversations/presentation` | 呈现层数据 | 

| PUT | `/v1/conversations/read-position` | 阅读位置 | 

| GET | `/v1/conversations/unread-status` | 未读状态 | 

| POST | `/v1/messages` | 发消息 | 

| POST | `/v1/messages/batch` | 批量发消息 | 

### 2.5 任务与自动化（7）

| 方法 | 路径 | 备注 | 

| GET | `/v1/tasks/{taskId}` | 任务详情 | 

| GET | `/v1/tasks/templates/types` | 模板类型 | 

| GET | `/v1/tasks/templates/{type}` | 按类型取模板 | 

| GET | `/v1/automations` | 自动化列表 | 

| GET | `/v1/automations/{automationId}` | 单个 | 

| PATCH | `/v1/automations/{automationId}` | 修改 | 

| DELETE | `/v1/automations/{automationId}` | 删除 | 

### 2.6 技能（4）

| 方法 | 路径 | 备注 | 

| GET | `/v1/skills` | 列表 | 

| GET | `/v1/skills/{skillName}` | 单个 | 

| PATCH | `/v1/skills/{skillName}` | 修改 | 

| DELETE | `/v1/skills/{skillName}` | 删除 | 

### 2.7 今日页与简报（12）

| 方法 | 路径 | 版本层 | 

| GET | `/v1/today-pages/latest` | v1 | 

| POST | `/v1/today-pages/send-message` | v1 | 

| PUT | `/v2/today-pages/batches/{batchId}/read` | v2 | 

| GET | `/v3/today/batch` | v3 | 

| GET | `/v3/today/batch/{batchId}` | v3 | 

| GET | `/v3/today/client-cards/{cardId}/revisions/{dataRevision}` | v3 | 

| GET | `/api/today-pages/v2/briefs/preferences` | BFF | 

| GET | `/api/today-pages/v2/card-feedback/options` | BFF | 

| PUT | `/api/today-pages/v2/briefs?kind=` | BFF | 

| PUT | `/api/today-pages/v2/briefs/{id}/enabled` | 单条开关 | 

| PUT | `/api/today-pages/v2/briefs/{id}/preference` | 单条偏好 | 

| PUT | `/api/today-pages/v2/briefs/{id}/schedule` | 单条定时 | 

三个版本并存（v1 / v2 / v3）——说明今日页重构过两次，且旧版没下线。

三条克制机制在 BFF 层（`briefs/{id}/enabled` / `preference` / `schedule`）——和 L5b 从 zod 里看到的字段互相印证。

### 2.8 卡片与 Live Widget（9）

| 方法 | 路径 | 备注 | 

| POST | `/v1/cards/{cardId}/submit` | 提交卡片 | 

| POST | `/v1/cards/{cardId}/connector-auth/start` | 卡片内授权 | 

| POST | `/v1/cards/{cardId}/connector-auth/authorize` | 卡片内授权（BFF） | 

| DELETE | `/v1/live-widgets/widgets/{widgetId}` | 删除 | 

| POST | `/v1/live-widgets/widgets/{widgetId}/regenerate` | 重新生成 | 

| POST | `/v1/live-widget-automations/create` | 建自动化 | 

| POST | `/v1/live-widget-automations/plan` | 规划 | 

| GET | `/v1/live-widget-automations/templates` | 模板 | 

| GET | `/v3/today/client-cards/{cardId}/revisions/{dataRevision}` | 卡片数据版本 | 

### 2.9 健康（6）

| 方法 | 路径 | 

| GET | `/v1/health/overview` | 

| GET | `/v1/health/metrics` | 

| GET | `/v1/health/metric-groups` | 

| GET | `/v1/health/connectors` | 

| GET | `/v1/health/html-reports` | 

| GET | `/v1/health/notes` | 

### 2.10 文件（5）

| 方法 | 路径 | 

| GET | `/v1/file-links` | 

| DELETE | `/v1/file-links/{id}` | 

| POST | `/v1/files` | 

| POST | `/v1/files/{fileId}/versions/{versionId}/links` | 

| POST | `/v1/files/share-links` | 

### 2.11 录音与语音（6）

| 方法 | 路径 | 

| GET | `/v1/recording-notes` | 

| GET | `/v1/recording-notes/{recordingId}` | 

| POST | `/v1/recording-notes/{recordingId}/retry` | 

| POST | `/v1/recording-notes/{recordingId}/share-link` | 

| POST | `/v1/voice-captures/{captureId}/segment-batches` | 

| GET | `/v1/voice-captures/{captureId}/transcripts` | 

### 2.12 定价与额度（14）

| 方法 | 路径 | 备注 | 

| GET | `/v1/pricing/plans` | 套餐列表 | 

| GET | `/v1/pricing/status` | 订阅状态 | 

| GET | `/v1/pricing/billing` | 账务 | 

| GET | `/v1/pricing/notices` | 通知 | 

| POST | `/v1/pricing/notices/ack` | 确认通知 | 

| GET | `/v1/pricing/resets` | 额度重置 | 

| POST | `/v1/pricing/resets` | 用重置 | 

| PUT | `/v1/pricing/model-option` | 模型选项 | 

| POST | `/v1/pricing/purchase-intent` | 购买意向 | 

| POST | `/v1/pricing/trial/skip` | 跳过试用 | 

| GET | `/v1/pricing/live-celebrations` | 实时庆祝 | 

| POST | `/v1/pricing/live-celebrations/ack` | 确认 | 

| GET | `/v1/pricing/contact-us` | 联系销售 | 

| POST | `/v1/pricing/contact-us` | 提交咨询 | 

### 2.13 引导（5）

| 方法 | 路径 | 

| GET | `/v1/onboarding/v2/steps/init` | 

| GET | `/v1/onboarding/v2/steps/{step}` | 

| POST | `/v1/onboarding/v2/steps/{step}` | 

| POST | `/v1/onboarding/v2/connectors/fast-fetch-results` | 

| GET | `/v1/onboarding/celebration` | 

### 2.14 进行中的事（Ongoings，5）

| 方法 | 路径 | 

| GET | `/v1/ongoings` | 

| GET | `/v1/ongoings/{ongoingId}` | 

| GET | `/v1/ongoings/{ongoingId}/automations` | 

| GET | `/v1/ongoings/{ongoingId}/history` | 

| POST | `/v1/ongoings/{ongoingId}/lifecycle` | 

Ongoings 是一个之前完全没注意到的功能域。 有 lifecycle（生命周期）、automations（关联自动化）、history（历史）。这是"长期跟踪一件事"的独立实体，和 task（一次性任务）、automation（定时）都不同。

### 2.15 反馈与评分（5）

| 方法 | 路径 | 

| POST | `/v1/object-feedbacks` | 

| GET | `/v1/object-feedbacks/{feedbackId}` | 

| PATCH | `/v1/object-feedbacks/{feedbackId}` | 

| GET | `/v1/object-feedbacks/config` | 

| POST | `/v1/object-ratings/{ratingId}/submit` | 

### 2.16 增长与邀请（3）

| 方法 | 路径 | 

| GET | `/v1/growth/invitations/config` | 

| GET | `/v1/growth/invitations/me/link` | 

| POST | `/v1/growth/invitations/me/link` | 

### 2.17 设备（2）

| 方法 | 路径 | 

| GET | `/v1/devices` | 

| DELETE | `/v1/devices/{deviceId}` | 

### 2.18 其他（13）

| 方法 | 路径 | 备注 | 

| GET | `/v1/config` | 配置 | 

| GET | `/v1/guides` | 引导内容 | 

| GET | `/v1/bff/profile` | 画像（v1） | 

| GET | `/v2/bff/profile` | 画像（v2） | 

| PATCH | `/v1/agents/default` | Agent 配置 | 

| GET | `/v1/memories/overview` | 记忆总览 | 

| GET | `/v1/diaries` | 日记 | 

| GET | `/v1/search` | 搜索 | 

| GET | `/v1/scheduled-actions` | 定时动作 | 

| GET | `/v1/chat-recommendations` | 聊天推荐 | 

| GET | `/v1/user-indicators` | 用户指标 | 

| POST | `/v1/user-indicators/ack` | 确认指标 | 

| GET | `/v1/browser/sessions` | 浏览器会话 | 

## 03与 L5b 的 2657 个 schema 的关系

#### 必须诚实说清：两者目前无法自动配对

路径有了（141 条），schema 有了（2657 个），但它们之间没有显式的映射关系。

原因：这个 api-client 不做 schema 校验——方法体里只有 `url` / `security` / `headers`，没有 `.parse()` 或 `.safeParse()`。zod schema 是类型生成物，用于编译期类型检查，运行时被剥离了。

### 3.1 可用的推断路径（三条，都是 B 级）

| 方法 | 依据 | 信度 | 

| 字段特征匹配 | schema 里的字段名含 `amountMicroUsd` → 对应 `/v1/pricing/*`；`recordingId` → `/v1/recording-notes/*` | 中 | 

| 枚举值交叉 | `accessPhase` 的 14 个取值 ↔ `/v1/pricing/status` 的响应 | 中高 | 

| 顺序对齐 | zod 文件中对象的出现顺序 = OpenAPI 生成顺序，与 api-client 的方法顺序有一定对应 | 低 | 

### 3.2 已确认的一处配对

```
// api-client
url: "/v1/automations/{automationId}"  + method: PATCH

// zod 变量表
r = enum(["queued","pending","planning","running",
         "pending_user_answer","completed","failed","stopped"])
    → 这是任务状态，出现在任务/自动化相关的响应里
```

## 04新发现：三层 API 并存

### 4.1 三个版本层同时在线

| 层 | 前缀 | 数量 | 作用 | 

| 服务端直连 | `/v1/` `/v2/` `/v3/` | ~110 | 直打 `api.todayai.cn`，Bearer 认证 | 

| BFF 代理 | `/api/` | ~28 | Next.js 路由，转发 + 加工 | 

| TCK 专用 | `/__tck/` | 3 | 卡片包上传与分发 | 

### 4.2 同一功能的多版本共存（迁移中的实证）

```
今日页
  /v1/today-pages/latest          ← 最老
  /v2/today-pages/batches/x/read
  /v3/today/batch                 ← 最新
  /api/today-pages/v2/briefs/...  ← BFF 转发层

画像
  /v1/bff/profile
  /v2/bff/profile                 ← 新
```

四套路径指向同一件事，全部保留。 这与 L5b 发现的「camelCase 与 snake_case 并存」是同一个现象——活系统的迁移痕迹。

## 05未闭合项

| # | 项 | 状态 | 

| 1 | 路径总数：本册 141 条 vs 老二报告 375 条 | 差距 234 — 老二扫的是运行时流量，含动态拼接路径；静态代码只能看到字面量 | 

| 2 | 请求体 / 响应体 ↔ schema 配对 | 未建立 — 需推断，非确证 | 

| 3 | 导出符号语义名（`Yr`/`rn`/`KP`） | 不可得 — 压缩器抹掉 | 

| 4 | 动态拼接的路径（如 `/v1/${resource}/${id}`） | 部分 — 只在 scan_paths 的 634 条里 | 

| 5 | WebSocket / SSE 端点 | 部分 — `/api/ws/ws-ticket` 已知，事件流未展开 | 

## 06数据文件

| 文件 | 内容 | 

| `api_full.tsv` | 141 条契约（method / path / style / 来源文件） | 

| `api_paths.csv` | 634 条路径字面量（含静态资源），去重后按前缀分组 | 

| `api_contract.tsv` | 116 条（仅 api-client 单文件版，已被 api_full 取代） | 

| `scan_paths.js` / `extract_api_all.js` | 提取器（可重跑） | 

<footer>
L5c · API 契约全量清单｜Today AI 1.27.1｜2026-11-26 01:14:52 CST

零安装 · 零 C 盘写入 · 纯 Node 内置模块 · 证据等级 A（代码静态提取）

本册只记录结构，不做评价。

</footer>

</body>
</html>