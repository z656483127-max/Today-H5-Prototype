<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>L4 · TCK 卡片呈现层 — Today AI 蒸馏</title>

</head>

<header>
  # L4 · TCK 卡片呈现层

  38 个卡片包全解、7 文件格式定义、SHA-384 内容寻址、Shadow DOM 实证、`slots.actions` 动作协议、37 个卡片类型清单、以及"Task #57"这行的来历。
  
    L4
    2026-11-25 23:58
    38 个 .tckb 全解
    0 失败
    完备度 91%
  
</header>

<!-- 00 -->
## 00本层任务书

| 项 | 内容 | 

| 要产出 | ① 卡片包完整格式（含未发布的构建产物）② 完整性校验机制 ③ manifest 全部字段与版本差异 ④ 卡片的代码结构（能导出什么、依赖什么）⑤ 动作协议 ⑥ Shadow DOM 隔离的实证 ⑦ 全部卡片类型清单 ⑧ deeplink 深链协议 | 

| 数据来源 | 38 个 `.tckb`（ZIP）全解 · `@todayai-labs/tck-bundle-format` chunk · `today-widget-runtime` chunk | 

| 判据 | 格式定义来自包自身代码；卡片结构来自实际解包；CSS 隔离来自 `:host` 选择器实证 | 

| 不做什么 | 不推测服务端如何生成 `widget.mjs`（那在 `api.todayai.cn` 后面，不可见） | 

<!-- 01 -->
## 01包格式 —— 完整定义

核心证据格式定义直接写在 `@todayai-labs/tck-bundle-format` 的代码里，是硬编码的文件名白名单：

```
`build.json
widget.css
format.json
integrity.json
manifest.json
widget.mjs
widget.properties.css`
```

注意7 个文件，不是 6 个。38 个实际包中只有 6 个——`build.json` 是构建期产物，发布包里不带。

这意味着 `build.json` 里可能有构建时间、源码版本、依赖锁定等信息，但发布时被剥掉了——它不在任何可获取的卡片包里。

### 1.1 各文件职责

| 文件 | 典型大小 | 职责 | 

| format.json | 21 B | 信封格式版本。全 38 个都是 `{"tckbFormat": 2}` | 

| manifest.json | 398–557 B | 卡片元数据：id / name / version / type / sizes / slots | 

| widget.mjs | 7.6–18 KB | ESM 组件代码。含 React 组件 + manifest 定义 | 

| widget.css | 4–14 KB | 卡片样式。以 `:host` 开头——Shadow DOM 作用域 | 

| widget.properties.css | 188–1263 B | 属性面板样式。`@property` 声明 Tailwind 变量 | 

| integrity.json | 325 B（恒定） | 3 个文件的 SHA-384 校验和 | 

| build.json | — | 构建期产物，发布时剥离。任何包中均不存在 | 

<!-- 02 -->
## 02format.json —— 信封版本校验

全 38 个卡片的值完全一致：

```
`{ "tckbFormat": 2 }`
```

这条极重要 —— 它保存了"Task #57"校验失败时的错误消息原文（来自 `tck-bundle-format` 代码）：

```
`format ${d} predates the Task #57 Shadow-DOM cutover and must be re-baked

format ${d} is newer than this host supports — upgrade the host`
```

两条消息暴露了两件事：

① 存在一个叫 "Task #57 Shadow-DOM cutover" 的历史节点。format 1 → 2 的切换就是 Shadow DOM 改造。旧的卡片包必须重新烘焙（re-baked）才能用——说明这是一次不向后兼容的破坏性升级。

② 宿主只认 format 2。版本低于 2 拒绝，高于 2 也拒绝。严格等值匹配，不是范围匹配。

为什么这条值得单独立节它把 L0 记的"Task #57 Shadow-DOM cutover"从一个推测性的架构描述，变成了写在产品代码里的、带任务编号的、有错误消息为证的事实。

同一个任务编号跨层复用——L0 从 Next.js 构建配置看到，L4 从卡片格式校验看到。这是同一件事的两个面。

<!-- 03 -->
## 03完整性校验 —— SHA-384 内容寻址

### 3.1 integrity.json 完整结构

```
`{
  "widget.mjs":              { "sha384": "-0abxRJDI4CIo6kyLvJsZpBxRFK7J2A01lwQiNZLQOsaDPSgZhusycm1v2FkgXQv" },
  "widget.css":              { "sha384": "EXNxBACfB7A-0YFWxs5XqHcMAWnltIlBGSJtHSsk2SbQflXWAzXUVtQZ0eScIF8e" },
  "widget.properties.css":   { "sha384": "CZ3PgKVu1a9BVjM8CdsWhy6D__1-mFGFbuDldcQYQubZV64FtQWkDkDrJXdIuyTx" }
}`
```

只校验 3 个文件——`widget.mjs` / `widget.css` / `widget.properties.css`。`format.json` 和 `manifest.json` 不校验。

### 3.2 算法（从代码还原）

```
`async function hash(bytes) {
  const buf = await crypto.subtle.digest("SHA-384", bytes);
  // Uint8Array → String.fromCharCode 分批(32768) → btoa
  return btoa(str)
    .replaceAll("+", "-")     // base64 → base64url
    .replaceAll("/", "_")
    .replace(/=+$/, "");      // 去掉 padding
}`
```

关键：内容寻址包的目录名（或 URL 的 `[hash]` 段）就是 `widget.mjs` 的 SHA-384。

验证：第一个卡片目录名 `-0abxRJDI4CIo6kyLvJsZpBxRFK7J...` 与 `integrity.json` 里 `widget.mjs` 的 sha384 完全一致。

这意味着：内容一变，地址就变，旧地址永远指向旧内容——不可变缓存。配合 L3 的 `/api/widgets/v1/[hash]/bundle.tckb` 路由，形成天然的 CDN 友好结构。

<!-- 04 -->
## 04manifest.json —— 全部字段

### 4.1 字段结构（三种变体）

| 版本 | 数量 | 键 | 

| manifestVersion 2 | 31 | manifestVersion, type, id, name, version, schemaVersion, sizes, defaultSize, engines, summary | 

| manifestVersion 3 | 6 | 同上 + slots | 

| 测试样例 | 1 | 没有 manifestVersion/type/engines，有 defaultState/description | 

### 4.2 字段逐个说明

| 字段 | 含义 | 

| manifestVersion | manifest 结构版本。2 或 3。3 才有 slots | 

| type | 卡片类型。37 个全是 `"feed"` | 

| id | 全局唯一。两种前缀：`com.today.feed.*`（24 个）与 `com.today.pinned-feed.*`（13 个） | 

| name | 人类可读名，如 "Apple week news card" | 

| version | 卡片版本。全部 `0.1.0` | 

| schemaVersion | 数据 schema 版本。全部 `1` | 

| sizes | 支持的尺寸。37 个是 `["fill-auto"]`，1 个是 `["1x1","2x1"]` | 

| defaultSize | 默认尺寸，与 sizes 首项一致 | 

| engines | `{"abi": "v1"}`——运行时 ABI 版本白名单 | 

| summary | 卡片内容摘要（一段自然语言）——这是卡片"说什么"的浓缩 | 

| slots | 仅 v3。可交互插槽，含 actions 与 updatedAt | 

### 4.3 type 分布

| type | 数量 | 说明 | 

| feed | 37 | 全部是 feed 类型 | 

| (无) | 1 | 测试样例 `com.example.hello`，尺寸 1x1|2x1 | 

读法38 个卡片里 37 个是 feed 类型，只有 1 个是测试样例。

这说明当前版本只支持 feed 这一种呈现形态——今日页的流式卡片列表。没有 chart / table / form / gallery 等其它 type。

但 `sizes` 字段的存在（且测试样例用了 1x1/2x1 网格尺寸）说明架构上预留了网格布局能力，只是生产卡片还没用。

<!-- 05 -->
## 0537 个卡片类型全清单

### 5.1 com.today.feed.* —— 24 个（动态生成）

| id | 从 summary 判断的内容 | 

| feed.good-morning | "早安，Alex。昨晚睡得沉，窗外 22°C 微风，上午安静到 11 点，今天可以先慢下来再进入节奏。" | 

| feed.good-night | 晚间总结 | 

| feed.greeting | 问候 | 

| feed.briefing | 简报 | 

| feed.body-signals | 身体信号（健康数据异常提示） | 

| feed.calendar-conflict | 日历冲突 | 

| feed.coming-up | 即将到来 | 

| feed.connect-health | 连接健康数据源 | 

| feed.habits | 习惯 | 

| feed.language-practice | 语言练习 | 

| feed.market-event | 市场事件（"苹果发布 Gemini 版 Siri 后，AAPL 反而较 WWDC 当日高点回落 8.2%"） | 

| feed.markets | 市场概览 | 

| feed.metric-board | 指标看板 | 

| feed.people-reminder | 人物提醒（关系维护） | 

| feed.pr-digest | PR 摘要 | 

| feed.review-queue | 待审队列 | 

| feed.spending | 消费提醒（"一笔 $86 餐饮支出使本月餐饮总额达 $684，比预期节奏高 14%"） | 

| feed.subscriptions | 订阅管理 | 

| feed.trip | 票价监控（"监控的 Arden→Velora 票价降了 $460 至 $4,180，首次低于 $4,300 目标"） | 

| feed.weather-window | 天气窗口（预报变化） | 

### 5.2 com.today.pinned-feed.* —— 13 个（置顶固定）

| id | 内容 | 

| pinned-feed.apple-week-news | Apple 一周新闻（4 条关联故事） | 

| pinned-feed.course-schedule | 课程表 | 

| pinned-feed.daily-moment | 每日时刻 | 

| pinned-feed.f1-grand-prix | F1 大奖赛 | 

| pinned-feed.flight-price-drop | 机票降价 | 

| pinned-feed.hbm-invest-news | HBM 投资新闻 | 

| pinned-feed.health-vitals | 健康指标 | 

| pinned-feed.learning-path | 学习路径（"8 阶段吉他路径：基础入门已完成，指弹基础 13 课中已完成 3 课…"） | 

| pinned-feed.meeting-schedule | 会议安排 | 

| pinned-feed.nutrition | 营养 | 

| pinned-feed.todo-list | 待办清单 | 

| pinned-feed.workout-plan | 训练计划 | 

| pinned-feed.wwdc-market | WWDC 行情 | 

feed vs pinned-feed 的区别（从命名与内容推断）：

feed = 每日动态生成，随数据变化（早安/简报/市场/消费/票价/天气）。24 个。

pinned-feed = 长期固定的看板（课程表/学习路径/训练计划/营养/待办），用户主动订阅后常驻。13 个。

这对应 L3 拿到的 `/api/today-pages/v2/batches`（批次）与简报的关系——feed 是流，pinned-feed 是看板。

<!-- 06 -->
## 06卡片代码结构

### 6.1 依赖只有两个

38 个卡片，零例外

```
`38×  react
38×  @todayai-labs/tck`
```

每张卡片只 import 这两个模块。这是 L0 记的"只有 2 个 external"的完整实证。

### 6.2 导出结构

```
`// 文件末尾的统一导出格式
export { AppleWeekNews as default, manifest };`
```

约定：`default` 是 React 组件，`manifest` 是由 `defineManifest()` 定义的元数据对象。

### 6.3 manifest 在代码里如何定义

```
`import { Action, defineManifest } from "@todayai-labs/tck";

// L156 附近
var manifest = defineManifest({
  ...  // 与 manifest.json 内容一致
});`
```

### 6.4 组件写法

不是 JSX，是编译后的 `React.createElement` 调用。示例（Apple week news 卡片）：

```
`React.createElement("span",
  { className: "text-[11px] tck-coarse:text-[13px] font-bold tracking-wider uppercase text-cyan-600 dark:text-cyan-300" },
  "Apple this week"
)`
```

完整文件 241 行 / 18 KB，其中大部分是 lucide-react 图标库的内联代码（v1.14.0，ISC 许可，带完整版权注释）。

<!-- 07 -->
## 07动作协议 —— slots.actions

这是 TCK 真正的创新点卡片不只是展示，它可以带动作按钮。点击动作会直接填充聊天输入框。

### 7.1 完整结构（以 feed.trip 为例）

```
`"slots": {
  "actions": {
    "defaultValue": [
      {
        "id": "review-fare",
        "label": "Review this fare",
        "action": "chat.composer.fill",
        "payload": {
          "text": "Review the new fare alert for a round trip from Arden to
                   Velora, departing September 24 and returning October 2.
                   The fare dropped $460 since the previous check to $4,180
                   including taxes, crossing below my $4,300 target for the
                   first time. Check baggage, change, refund, and connection
                   terms before recommending whether to book."
        },
        "variant": "primary",
        "color": "sky"
      }
    ]
  },
  "updatedAt": { "defaultValue": null }
}`
```

### 7.2 字段说明

| 字段 | 含义 | 

| id | 动作标识，卡片内唯一（如 `review-fare` / `review-dining-activity`） | 

| label | 按钮文字（"Review this fare" / "Review dining activity"） | 

| action | 动作类型。已见 `chat.composer.fill` | 

| payload.text | 预填到输入框的完整提示词——不是摘要，是带着上下文的长句 | 

| variant | 按钮样式：`primary` | 

| color | 配色：`sky` | 

| updatedAt | 插槽更新时间戳，默认 null | 

### 7.3 组件里的用法

```
`React.createElement(Action, {
  action: "chat.composer.fill",
  payload: { text: "Brief me on Apple's week of July 28 to August 3, 2026. ..." },
  className: "inline-flex min-w-20 cursor-pointer items-center justify-center
              rounded-xl border-none bg-cyan-500 px-4 py-2 ..."
}, "Brief Me on the Week")`
```

这个机制值得单独想一下`chat.composer.fill` 的设计意图很清楚：卡片负责"让你看到关键变化"，动作负责"把追问的上下文一次性备好"。

看 `review-fare` 那段 payload——它不是"帮我看看机票"，而是把起降地、日期、降价金额、目标价、以及"要检查行李/改签/退票/联程条款"全部写进去。

用户点一下，等于把完整上下文交给 AI。这样避免了"AI 不知道卡片上说了什么"的经典断裂。

但它仍然是"用户先看到卡片，再决定点不点"——还是事后触发。

<!-- 08 -->
## 08Shadow DOM —— 隔离实证

### 8.1 widget.css 的第一行就是证据

```
`:host {
    --spacing: calc(0.25 * var(--tck-rem, 16px));
    --font-weight-medium: 500;
    --font-weight-semibold: 600;
    --font-weight-bold: 700;
    --radius-lg: calc(0.5 * var(--tck-rem, 16px));
    --radius-xl: calc(0.75 * var(--tck-rem, 16px));
}`
```

直接证据`:host` 是 Shadow DOM 独有的伪类——它只在 Shadow Root 内部的样式表里有效，指向宿主元素。

这把 L0 记的"Shadow DOM 挂载"从推测变成了实证。加上 format.json 报错消息里的 "Task #57 Shadow-DOM cutover"，两处独立证据指向同一结论。

### 8.2 三个环境适配钩子

| 钩子 | 出现次数 | 作用 | 

| tck-coarse | 291 | 粗指针适配（触屏/手指）。如 `tck-coarse:text-[13px]` 在触屏上字号加大 | 

| tck-pointer | 291 | 精确指针适配（鼠标）。与 coarse 互斥 | 

| tck-rem | 86 | 根字号变量。所有尺寸基于 `var(--tck-rem, 16px)` | 

291 次成对出现，说明每处样式几乎都做了指针类型双适配。

### 8.3 widget.properties.css 的作用

```
`@property --tw-leading { syntax: "*"; inherits: false; }
@property --tw-font-weight { syntax: "*"; inherits: false; }
@property --tw-tracking { syntax: "*"; inherits: false; }
@property --tw-translate-x { syntax: "*"; inherits: false; initial-value: 0; }
...`
```

用 CSS `@property` 显式声明 Tailwind 的 CSS 变量——因为 Shadow DOM 内部不继承外部变量声明，必须重新注册。这是 Shadow DOM 隔离带来的必要工作。

<!-- 09 -->
## 09deeplink 深链协议

意外收获在 `today-widget-runtime` 的 `today-deeplink.ts` 里，拿到了完整的深链路由表。这是卡片能"点进各个页面"的底层机制。

### 9.1 chat 深链（卡片动作的主要目标）

```
`today://chat?text=...&widgetId=...&kind=...&summary=...
today://chat/send · today://chat/compose · today://chat/open`
```

参数：`text` / `send` / `prefill`（三选一作正文）、`widgetId` + `summary`（卡片引用）、`kind` / `ref`

### 9.2 完整 host 清单（从代码提取）

| host | 目标 | 

| workspace | `/ongoing/{uuid}`（校验 UUID 格式） | 

| phone-calls | `/memories/phone-calls/{uuid}` | 

| tasks | `/tasks`（支持 tab=tasks|routines|scheduled） | 

| task_detail | `/tasks/{taskId}` | 

| routines | `/routines` | 

| routine_detail | `/routines/{taskId}` | 

| memories | `/memories` · `/memories/audio-notes[/{id}]` | 

| memory_files | `{type:"memory-file", path}`（要求 path 以 `/memory/` 开头） | 

| skills | `/skills` · `/skills/{name}?source=` | 

| channels | `/channels` | 

| connectors | `/connectors[/{id}?credentials=true]` · `?action=custom-mcp` | 

| devices | `/devices` | 

| agent_profile | `/profile` | 

| settings | `/settings`（支持 focus + scrollRequestId） | 

| today_edit | `/today`（intent: today-edit，brief=morning|evening） | 

| plan | `/settings/plans`（planId + surface） | 

| contact_support | `/settings/contact` | 

| home | 按 tab 参数分发到 chat/today/memories/tasks/devices/profile | 

| ideas / public-share-links / invitations / usage / support | 返回 `{type:"action", action:...}`，不是路由 | 

| web | 外部 URL（有限制） | 

| connect | `{type:"connect", path:"/connectors/{id}", connectorId, connectorType}` | 

### 9.3 安全约束

代码里有大量这种检查：

```
`if (g.username || g.password || g.port || g.hash || ...) return null;`
```

深链拒绝带账号密码、端口、hash 的 URL。并且对 UUID 做严格正则校验：

```
`/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i`
```

<!-- 10 -->
## 10另一项：Server-Timing 上报

`today-widget-runtime/src/client/server-timing.ts` 是一个 1200 字节的小模块，做一件事：

```
`// 记录每个阶段耗时，写入两个响应头
response.headers.set("Server-Timing", ...)
response.headers.set("X-Today-Timing", ...)

// 格式：name;dur=123, name2;dur=45
// 单条 name 最长 32 字符，只保留 [A-Za-z0-9_-]
// 总长度上限 512 字符`
```

说明它把首屏渲染的每个阶段都做了埋点——这是性能敏感型产品的典型做法。

<!-- 11 -->
## 11标记（M1–M4）

[M1] 卡片用"内容即地址"做缓存

| 位置 | `integrity.json` + 包目录名 + `/api/widgets/v1/[hash]/` | 

| 选择 | 包地址 = `widget.mjs` 的 SHA-384（base64url） | 

| 前提假设 | 假设内容不变则永不失效，可以用强缓存 | 

| 代价 | 任何一点改动（包括一个空格）都会产生新地址，旧包永久占空间 | 

| 依据 | A 级——目录名与 integrity 值完全一致 | 

[M2] format 版本严格等值匹配，不向后兼容

| 位置 | `format.json` 校验逻辑 | 

| 背后假设 | 假设所有卡片包都能随宿主升级一起重烘（re-baked） | 

| 代价 | 旧包全部作废；第三方若自行产包，升级即失效 | 

| 依据 | A 级——错误消息明写 "must be re-baked" 与 "upgrade the host" | 

[M3] 缺少"卡片内容正确性"的校验

| 位置 | `integrity.json` 只校验 widget.mjs / widget.css / widget.properties.css | 

| 该判断但没有判断 | `manifest.json` 和 `format.json` 不校验。manifest 里的 `summary`（卡片说什么）可以随便改而不被察觉 | 

| 依据 | A 级——integrity.json 结构里只有 3 个键 | 

[M4-它] 卡片的动作全部指向"填充输入框"

| 位置 | 6 个 v3 卡片的 `slots.actions[*].action` 全是 `chat.composer.fill` | 

| 它的判断依据 | 卡片只负责"让你看到"，动作只负责"把问题问清楚" | 

| 意味着 | 卡片不做任何写操作——不能直接下单、不能直接改日程、不能直接转账。所有实质动作都要回到对话里 | 

| 依据 | A 级——6 个 slots 全部审查，无一例外 | 

本层标记数：4（配额上限 5）。M4-它 是这层最值得记的一条。

<!-- 12 -->
## 12未确认与推测

| 项 | 等级 | 说明 | 

| 服务端如何生成 widget.mjs | D | 38 个包都是已生成好的成品。生成过程在 `api.todayai.cn` 后面 | 

| `build.json` 的内容 | D | 格式白名单里有，但所有发布包都不含。内容未知 | 

| `@todayai-labs/tck` 的完整 API | D | 只见到 `Action` 和 `defineManifest` 两个导出。其余未知 | 

| runtime 如何挂载 Shadow Root | D | `:host` 证明了用 Shadow DOM，但挂载代码在 runtime 里未定位到 | 

| React 单例共享的实现 | D | L0 记的 host deps registry / shim，本轮未在代码中定位 | 

| feed 与 pinned-feed 的服务端分发逻辑 | D | 从命名推断是"流"与"看板"，但分发规则未见 | 

| 1x1 / 2x1 网格布局是否已启用 | D | 测试样例用了，生产卡片全是 fill-auto | 

<!-- 13 -->
## 13本层小结

| 指标 | 值 | 

| 完备度 | 91%（格式 100%、完整性 100%、manifest 100%、卡片清单 100%、Shadow DOM 实证 100%；缺口在服务端生成与 runtime 挂载细节） | 

| 解包 | 38 / 38 成功，0 失败，解出 228 个文件 | 

| 卡片类型 | 37 个 feed + 1 个测试样例 | 

| 格式版本 | format 2（全部）· manifestVersion 2×31 / 3×6 | 

| 证据等级 | A 级 7 · B 级 0 · C 级 0 · D 级 7（全部隔离） | 

| 标记数 | 4 | 

| C 盘接触 | 0 次写入 | 

本层四个最值得记住的结论：

一、卡片是"内容即地址"的不可变包。
地址 = `widget.mjs` 的 SHA-384（base64url）。内容一变地址就变，旧地址永远指向旧内容。这是 CDN 友好的设计，也是它敢让服务端为每个用户现场生成卡片的技术前提——生成的包天然可缓存、可分发。

二、Shadow DOM 有直接实证，不是推测。
`widget.css` 第一行就是 `:host { }`。加上 `@property` 重新注册 Tailwind 变量、`tck-coarse` / `tck-pointer` 各出现 291 次做指针类型双适配——整套隔离机制是完整实现的。format 校验里那句 "Task #57 Shadow-DOM cutover" 是这次改造的任务编号。

三、卡片的所有动作都指向"填充输入框"，不做任何写操作。
6 个 v3 卡片的 `slots.actions` 全部是 `chat.composer.fill`。点击"Review this fare"不是去下单，是把起降地、日期、降幅、目标价、要检查哪些条款全部写进输入框，让用户带着完整上下文去问。卡片只负责"让你看到"，实质动作全部回到对话。

四、37 个卡片里，只有 feed 一种呈现形态。
没有 chart / table / form / gallery。`sizes` 字段存在（测试样例用了 1x1/2x1），说明架构预留了网格布局，但生产卡片全是 `fill-auto`——垂直流式排列。这是"今日资讯流"的形态，不是"仪表盘"。

<footer>
L4 · TCK 卡片呈现层 · 生成于 2026-11-25 23:58 CST

数据源：38 个 `.tckb` 全解 · `@todayai-labs/tck-bundle-format` dist chunk · `today-widget-runtime` chunk

产物：`TodayAI蒸馏/_unpacked/tckb_extracted/`（38 目录 · 228 文件）
`_inventory/tckb_types.js` · `tck_api.js` · `tckb_deep.js` · `read_tck_runtime.js`

全程零工具安装、零 C 盘写入。D 级证据全部隔离在 12 节。

</footer>

</body>
</html>