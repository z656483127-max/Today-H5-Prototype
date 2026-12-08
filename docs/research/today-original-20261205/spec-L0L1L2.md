# spec-L0L1L2 · 三份架构文档逐字提取报告

> 输入（逐字通读，未跳读）：
> - `03_L0_证据底座.html`（30,933 字符 / 12 个 h2 / 266 行转文本 / 12,726 字）
> - `04_L1_客户端外壳与进程架构.html`（77,271 字符 / 12 个 h2 / 638 行转文本 / 32,582 字）
> - `05_L2_PlatformHost原生宿主.html`（47,288 字符 / 12 个标题块 / 436 行转文本 / 20,803 字）
>
> 提取项：①81 页面清单 ②47 API 清单 ③34 WebBridge + 79 IPC 结构 ④45 本地工具（名称+schema 要点）
> 证据标记：【文档§节】= 该 HTML 的章节；【数据文件】= `02_核心数据/` 原始数据；【推断】= 由路由名/字段名推得，文档未直述。

---

## 00 通读记录与一处前提更正

| 文档 | 章节结构（h2/标题块） | 逐字读完 | 关键产出 |
|---|---|---|---|
| 03 L0 | 00 任务书 / 01 安装根 / 02 版本目录 / 03 resources / 04 asar 规模 / 05 版本标记 / 06 证据等级 / 07 解决矛盾 / 08 标记 / 09 D 级 / 10 游离 / 11 小结 | ✅ 全 266 行 | 128 路由定论（81+47）、版本差异、证据等级、主应用代号 opal |
| 04 L1 | 00 任务书 / 01 打包 / 02 文件清单 184 / 03 源码模块树 410 / 04 进程与运行时 / 05 配置体系 / 06 启动链路 / 07 同步重试 / 08 安全 / 09 标记 / 10 D 级 / 11 小结 | ✅ 全 638 行 | 5 进程模型、34 WebBridge 契约、79 IPC、三环境配置、六步启动 |
| 05 L2 | 00 任务书 / 01 性质 / 02 解包 / 03 应用代码 / 04 模块结构 / 05 工具全集 / 06 ghost / 07 fs / 08 其他组 / 09 音频 / 10 权限 / 11 安全 / 12 能力边界 / 13 标记 / 14 D 级 / 15 小结 | ✅ 全 436 行 | .NET 10 判定、108 entry、30+22 工具、fs 四根、ghost/Recipe 边界 |

**前提更正（重要）**：任务描述把 03 称为「81 页+47 API 逐页列」，但 03 正文 **只给出计数与 30 条 opal 路由，没有逐一列出 81/47**（03§07 仅 4 行统计表 + 30 条 opal 分组表；全文无 128 行路由表，也不含 `/api/**` 清单）。
本报告 ①② 的逐页清单改用同包权威数据 `02_核心数据/route_chunks.tsv`（128 行，`type=page` 81 / `type=route` 47，由 `app-path-routes-manifest.json` 逐条落表），用途取自 `06_L3§2.1`（opal 30 条）与 `02§4.1/§4.2`，无文档依据的用途标【推断】。这属于"以数据文件补文档缺口"，不是编造。

---

## 01 L0 证据底座（03）事实摘要

### 1.1 安装根与双版本（03§01–03）

| 事实 | 值 | 证据 |
|---|---|---|
| 激活版本机制 | `.today-active` 与 `.today-latest` 同指 `406ed700-…`，无"已下载未切换"版本 | 03§01 |
| 版本目录 | 1.26.0(2000229) / 1.27.1(2000280)，各 24 文件 + 2 目录 | 03§02 |
| 目录合计 | 314.72 MB → 314.92 MB（+0.20 MB，0.06%） | 03§02 |
| Electron 运行时 | `TodayCN.runtime.exe` 两版均 228.42 MB，字节完全一致 | 03§02 |
| 变动文件 | 10 个 .exe/.dll，增量 10–56 KB；`today-windows-foreground.node` +14 KB | 03§03 |
| PlatformHost | `TodayWindowsPlatformHost.exe` 两版 36.44 MB 字节一致 → L2 拆一次覆盖两版 | 03§03 |
| asar 规模 | app.asar 1,895 文件/208 目录/41.70 MB；prod.asar 4,918/801/114.58 MB | 03§04 |
| 主应用入口 | `dist/app/app/index.js` 10.70 MB / 289,565 行，未压缩可读 | 03§04、§06 |
| preload | `dist/preload/desktop.cjs` 910.7 KB / 24,826 行（WebBridge 契约定义处） | 03§04、§06 |
| 独立页面 | `dist/pages/` 17 个（8 调试 + 1 日志上传 + 3 业务浮层 + 3 系统页 + 更新弹窗 + 工具权限） | 03§04、04§2.6 |
| source map | 389 个 chunk 仅 1 个 .js.map 且为空壳 `{sources:[],sections:[]}` → 前端不可还原 | 03§06 |

### 1.2 版本标记（03§05）

| 字段 | 1.26.0 | 1.27.1 | 结论 |
|---|---|---|---|
| `sourceRevision` | 1969c2a… | 2433c9e… | 客户端代码变了 |
| `manifestSha256` | dd1d8b6… | dd1d8b6… | 工具清单未变 |
| `catalogVersion` | sha256:8d99ad1… | 同左 | 内容寻址，未变 |
| `toolCount` | 53 | 53 | 工具数未变 |
| web `buildId` | GRkTnDx… | DojaXwY… | Web 层独立演进 |
| 完整性校验文件数 | 980 | 995 | +15，与新增 installer-workspace 吻合 |

### 1.3 证据等级修正（03§06）

| 层 | 原估 | 修正 | 依据 |
|---|---|---|---|
| L1 外壳 | 90% | **98%**（上调） | 主进程/preload/web-runtime-host 全未压缩 |
| L3 前端 | 90% | **45%**（下调） | 零 source map，389 压缩 chunk |
| L4 TCK | 90% | 90% | TCK shim 未压缩（3 文件 47.25 KB） |
| L2 原生 | 25% | 25% | PlatformHost 当时仍是黑盒（后被 05 推翻为 .NET） |

### 1.4 128 路由定论（03§07）

| 分类 | 数量 | 判据 |
|---|---|---|
| 页面 page | **81** | manifest 中 `/page` 结尾 |
| 接口 route | **47** | manifest 中 `/route` 结尾 |
| 合计 | **128** | 与 `app-path-routes-manifest.json`（9,009 B）条目总数一致 |

03§02b 另给「主界面 30 路由、七组」：首页与今日、记忆、任务与例程、健康、日记与进行中、对话与浏览、个人。**该表分组计数有内部错误**（"首页与今日 3"实列 4 条、"记忆 5"实列 6 条、"对话与浏览 2"实列 3 条），但 30 条总数正确。
主应用内部代号 **opal**（`(app)/(main-app)/(opal)/`）。

---

## 02 ① 81 页面完整清单（页名 + 用途）

口径：`route_chunks.tsv` 中 `type=page` 共 81 条；下表按 13 个路由组归类，序号即数据文件顺序。用途来源：opal 30 条 = 06§2.1 原表（A 级）；其余 = 路由名/分组语义【推断】+ 02§4.1、92§3.1 分组说明（B 级）。

### A. 根级错误页（2）

| # | 路由 | 页名 / 用途 | 证据 |
|---|---|---|---|
| 1 | `/_global-error` | 全局错误页（顶层 error boundary） | route_chunks.tsv【推断】 |
| 2 | `/_not-found` | 404 未找到页 | route_chunks.tsv【推断】 |

### B. `(app)/(auth)` 认证（9）

| # | 路由 | 页名 / 用途 | 证据 |
|---|---|---|---|
| 3 | `/accept-invitation/[id]` | 接受邀请（邀请注册） | route_chunks.tsv；02§4.1【推断】 |
| 4 | `/callback` | 登录回调 | 同上 |
| 5 | `/forget-password` | 忘记密码 | 同上 |
| 6 | `/login/desktop-auth` | 桌面端登录授权 | 同上 |
| 7 | `/login` | 登录 | 同上 |
| 8 | `/login/popup-callback` | 登录弹窗回调 | 同上 |
| 9 | `/reset-password` | 重置密码 | 同上 |
| 10 | `/two-factor/otp` | 两步验证 · OTP 输入 | 同上 |
| 11 | `/two-factor` | 两步验证 | 同上 |

### C. `(app)/(authenticated-chromeless)` 无外壳视图（7）

| # | 路由 | 页名 / 用途 | 证据 |
|---|---|---|---|
| 12 | `/feed/[[...batchId]]` | Feed 画布（按批次，无边框窗口） | 06§02；组件 `feed-canvas-route-mount` |
| 13 | `/feeds` | Feed 列表 | 06§02【推断】 |
| 14 | `/artifact-preview` | 制品预览 | 组件 `artifact-preview-page` |
| 15 | `/browser-viewer` | 浏览器查看器（对应 04§4.1 渲染进程/查看窗） | 组件 `viewer-page`；04§4.1 |
| 16 | `/file-preview/[...path]` | 文件预览 | 组件 `file-preview-page` |
| 17 | `/markdown/[...path]` | Markdown 文件预览 | 组件 `markdown-file-page` |
| 18 | `/settings-panel` | 设置面板（无外壳） | 06§02【推断】 |

### D. `(app)/(dashboard)` 账号/管理（7）

| # | 路由 | 页名 / 用途 | 证据 |
|---|---|---|---|
| 19 | `/account` | 账号页 | 02§4.1 |
| 20 | `/admin/[[...path]]` | 管理后台（catch-all） | 02§4.1【推断】 |
| 21 | `/legacy/connections` | 旧版连接管理 | 02§4.1 |
| 22 | `/legacy/devices/approve` | 旧版设备授权 · 通过 | 02§4.1 |
| 23 | `/legacy/devices/denied` | 旧版设备授权 · 拒绝 | 02§4.1 |
| 24 | `/legacy/devices` | 旧版设备列表 | 02§4.1 |
| 25 | `/legacy/devices/success` | 旧版设备授权 · 成功 | 02§4.1 |

### E. `(app)/(dev)`（1）

| # | 路由 | 页名 / 用途 | 证据 |
|---|---|---|---|
| 26 | `/dev-test` | 开发测试页 | 02§4.1 |

### F. `(app)/(legal)` 法务（6 页；另有 `/license` 是 route，见 47 API #4）

| # | 路由 | 页名 / 用途 | 证据 |
|---|---|---|---|
| 27 | `/app-permissions` | 应用权限说明 | 02§4.1 |
| 28 | `/personal-info` | 个人信息说明 | 02§4.1 |
| 29 | `/privacy` | 隐私政策 | 02§4.1 |
| 30 | `/support` | 支持页 | 路由名【推断】 |
| 31 | `/terms` | 服务条款 | 02§4.1 |
| 32 | `/third-party-sharing` | 第三方共享说明 | 02§4.1 |

### G. `(app)/(main-app)/(opal)` 核心业务（30）

| # | 路由 | 页名 / 用途（06§2.1 原文） | i18n 域 |
|---|---|---|---|
| 50 | `/`（opal 根） | 主页（today-page.tsx，`/` 与 `/today` 共用） | today |
| 61 | `/today` | 今日页（当前默认） | today · dayInProgress |
| 60 | `/today-v3` | 今日页 v3（新版本） | today |
| 62 | `/today/v1` | 今日页 v1（旧版，保留兼容） | today |
| 35 | `/chat` | 对话 | chat（217 条） |
| 33 | `/browser` | 浏览器（代操作） | browserUse（64 条） |
| 34 | `/calendar` | 日历 | — |
| 36 | `/diaries` | 日记列表 | memory.diaries |
| 37 | `/diary/[date]` | 按日期的日记 | memory.diaries |
| 45 | `/memories` | 记忆总览 | memory（124 条） |
| 42 | `/memories/[...id]` | 记忆详情 | memory |
| 44 | `/memories/audio-notes` | 录音笔记 | audioNotes（84 条） |
| 43 | `/memories/audio-notes/[recordingId]` | 单条录音 | audioNotes |
| 47 | `/memories/phone-calls` | 通话记录 | phone-calls |
| 46 | `/memories/phone-calls/[callId]` | 单条通话 | phone-calls |
| 49 | `/ongoing` | 进行中 | — |
| 48 | `/ongoing/[id]` | 进行中详情 | — |
| 39 | `/health` | 健康主页 | health（283 条，最大域） |
| 41 | `/health/signals` | 健康信号 | health |
| 40 | `/health/reports` | 健康报告 | health |
| 38 | `/health/notes/[id]` | 健康笔记 | health |
| 58 | `/tasks` | 任务列表 | task（63 条） |
| 57 | `/tasks/new` | 新建任务 | task |
| 56 | `/tasks/[id]` | 任务详情 | task |
| 59 | `/tasks/routines/[id]` | 任务下的定时 | routines |
| 55 | `/routines` | 定时任务列表 | routines（33 条） |
| 54 | `/routines/[id]` | 定时任务详情 | routines |
| 52 | `/profile` | 个人资料 | agentProfile（81 条） |
| 51 | `/profile/about` | 关于助理 | agentProfile |
| 53 | `/rapport` | 亲密度 | agentProfile.rapport* |

（注：上表第 1 列 50/61/60… 为 route_chunks.tsv 原序号，便于回查；`/ongoing` 序号 49、`/ongoing/[id]` 48 在此按语义重排，原序号见数据文件。）

### H. `(app)/(oauth)` 授权流程（5）

| # | 路由 | 页名 / 用途 | 证据 |
|---|---|---|---|
| 63 | `/oauth/consent` | OAuth 授权同意 | 02§4.1 |
| 64 | `/oauth/popup/callback` | OAuth 弹窗回调 | 02§4.1【推断】 |
| 65 | `/oauth/popup/preparing` | OAuth 弹窗准备中 | 02§4.1【推断】 |
| 66 | `/oauth/select-account` | 选择账号 | 02§4.1 |
| 67 | `/oauth/select-organization` | 选择组织 | 02§4.1 |

### I. `(app)/(paywall)` 付费墙（1）

| # | 路由 | 页名 / 用途 | 证据 |
|---|---|---|---|
| 68 | `/pay-package` | 付费套餐页 | 02§4.1；06§5.8（三档 Free/Pro/Ultra） |

### J. `(app)/(public)` 公开页（9）

| # | 路由 | 页名 / 用途 | 证据 |
|---|---|---|---|
| 69 | `/connect/telegram` | Telegram 连接 | 02§4.1 |
| 70 | `/downloads/ios-early-access/apply` | iOS 内测申请 | route_chunks【推断】 |
| 71 | `/downloads/ios-early-access` | iOS 内测说明 | 同上 |
| 72 | `/downloads` | 下载页 | 同上 |
| 73 | `/landing` | 落地页 | 02§4.1 |
| 74 | `/share/[encodedUrl]` | 文件分享详情 | 组件 `file-share-page-client` |
| 75 | `/share` | 分享入口（旧分享重定向） | 组件 `legacy-file-share-redirect` |
| 76 | `/thanks` | 感谢页 | route_chunks【推断】 |
| 77 | `/waitlist` | 候补名单 | 02§4.1 |

### K–M. 连接器授权与 Demo（4）

| # | 路由 | 页名 / 用途 | 证据 |
|---|---|---|---|
| 78 | `/connectors/dingtalk/cli-access-request` | 钉钉 CLI 授权申请（`(connector-auth)` 组） | 组件 `features/dingtalk-cli-permission/page` |
| 79 | `/notifications-demo` | 通知演示（`(today-demo-manager)`） | 06§02【推断】 |
| 80 | `/today-demo` | Demo 管理页（`(today-demo-manager)`） | 06§02 |
| 81 | `/today-demo/scene` | Demo 场景页（`(today-demo-scene)`，无外壳） | 04§08 `isTodayDemoSceneUrl` 只认 `/today-demo/scene` |

### 81 页分组计数（manifest 权威，与 02§4.1 不同）

| 组 | 条数 |
|---|---|
| 根错误页 | 2 |
| (app)/(auth) | 9 |
| (app)/(authenticated-chromeless) | 7 |
| (app)/(dashboard) | 7 |
| (app)/(dev) | 1 |
| (app)/(legal) | 6 |
| (app)/(main-app)/(opal) | 30 |
| (app)/(oauth) | 5 |
| (app)/(paywall) | 1 |
| (app)/(public) | 9 |
| (connector-auth) | 1 |
| (today-demo-manager) | 2 |
| (today-demo-scene) | 1 |
| **合计** | **81** |

**偏差**：02§4.1 写 `(app)/(public) 3`、`(app)/(dashboard) 6`、`其他 13`，按 manifest 实为 public 9 / dashboard 7 / 其他 6（根 2 + connector-auth 1 + demo 3）；总数仍为 81，属分组表与清单不一致（C 级口径问题，不影响 81/47 定论）。92§3.1 同样有 legal 7、public 3 的旧口径。

---

## 03 ② 47 API 完整清单

口径：`route_chunks.tsv` 中 `type=route` 共 47 条 = **39 条 `/api/**` + 2 条 `.well-known` + 6 条其他 route handler**（`_msw-tckb`、`(legal)/license`、`build-info.json`、`demo/notification-assets`、`monitoring`、`open-app`）。
与 02§4.1「api/** 46 + legal 1」不符——按文件名实际是 39 + 8，但合计仍 47。这是"47=47"的来源分歧，报告在 06 节列矛盾。

### 39 条 `/api/**`（BFF / Next.js route handler）

| # | 路由 | 用途 | 证据 |
|---|---|---|---|
| 5 | `/api/__tck/v1/widgets/[hash]/bundle.tckb` | TCK 内部/测试路径 · 卡片包 | 06§6.2 |
| 6 | `/api/__tck/v1/widgets/[hash]/widget.css` | 同上 · 样式 | 06§6.2 |
| 7 | `/api/__tck/v1/widgets/[hash]/widget.mjs` | 同上 · 组件代码 | 06§6.2 |
| 8 | `/api/__tck/v1/widgets/[hash]/widget.properties.css` | 同上 · 属性面板样式 | 06§6.2 |
| 9 | `/api/auth/[...all]` | 认证聚合路由（better-auth 全量入口） | 06§7.2 |
| 10 | `/api/auth/desktop-session/callback` | 桌面会话回调 | 06§7.2 |
| 11 | `/api/auth/desktop-session` | 桌面会话（设备授权换会话） | 06§7.2 |
| 12 | `/api/auth/token` | 令牌签发 | 06§7.2 |
| 13 | `/api/auth/userinfo` | 用户信息 | 06§7.2 |
| 14 | `/api/chat-file/[...path]` | 聊天文件代理 | 06§7.2 |
| 15 | `/api/chat-image/[...path]` | 聊天图片代理 | 06§7.2 |
| 16 | `/api/feature-flags` | 功能开关（远程 flag） | 06§7.2；02§4.2 双开关 |
| 17 | `/api/live-widgets/v1/widgets/[widgetId]/regenerate` | 实时卡片 · 重新生成 | 06§6.2 |
| 18 | `/api/live-widgets/v1/widgets/[widgetId]` | 实时卡片实例 | 06§6.2 |
| 19 | `/api/public/android-apk-download` | Android APK 下载 | 06§7.2 |
| 20 | `/api/public/dingtalk/cli-access-request/[operation]` | 钉钉 CLI 接入申请 | 06§7.2 |
| 21 | `/api/public/ios-early-access/status` | iOS 内测状态 | 06§7.2 |
| 22 | `/api/public/registration-waitlist` | 注册候补 | 06§7.2 |
| 23 | `/api/recordings/[captureId]/segments` | 录音分段上传（对应 `segment-`/`segment-batches`） | 05§9.2；12§2.11 |
| 24 | `/api/today-pages/v2/batches/[batchId]/read` | 批次标记已读 | 06§6.3 |
| 25 | `/api/today-pages/v2/batches/[batchId]` | 单批次 | 06§6.3 |
| 26 | `/api/today-pages/v2/batches` | 批次列表/创建 | 06§6.3 |
| 27 | `/api/today-pages/v2/briefs/[briefId]/enabled` | 单条简报开关 | 06§6.3 |
| 28 | `/api/today-pages/v2/briefs/[briefId]/preference` | 单条简报偏好 | 06§6.3 |
| 29 | `/api/today-pages/v2/briefs/[briefId]/schedule` | 单条简报推送时间 | 06§6.3 |
| 30 | `/api/today-pages/v2/briefs/generate` | 生成简报 | 06§6.3 |
| 31 | `/api/today-pages/v2/briefs/preferences` | 简报全局偏好 | 06§6.3 |
| 32 | `/api/today-pages/v2/briefs` | 简报列表 | 06§6.3 |
| 33 | `/api/today-pages/v2/card-feedback/options` | 卡片反馈选项 | 06§6.3 |
| 34 | `/api/today-pages/v2/widgets/[widgetId]/adjust` | 调整卡片 | 06§6.3 |
| 35 | `/api/today-pages/v2/widgets/[widgetId]/not-interested` | 卡片"不感兴趣" | 06§6.3 |
| 36 | `/api/today-pages/v2/widgets/[widgetId]/reports` | 卡片报告 | 06§6.3 |
| 37 | `/api/token` | 令牌（与 auth/token 不同路径） | 06§7.2 |
| 38 | `/api/widgets/v1/[hash]/bundle.tckb` | TCK 正式路径 · 卡片包 | 06§6.2 |
| 39 | `/api/widgets/v1/[hash]/widget.css` | TCK 正式 · 样式 | 06§6.2 |
| 40 | `/api/widgets/v1/[hash]/widget.mjs` | TCK 正式 · 组件代码 | 06§6.2 |
| 41 | `/api/widgets/v1/[hash]/widget.properties.css` | TCK 正式 · 属性面板样式 | 06§6.2 |
| 42 | `/api/ws/registry/devices` | WebSocket 设备注册 | 06§7.3 |
| 43 | `/api/ws/ws-ticket` | WebSocket 取票（唯一实时通道入口） | 06§7.3 |

### 8 条非 `/api` route handler

| # | 路由 | 用途 | 证据 |
|---|---|---|---|
| 1 | `/_msw-tckb/[hash]` | MSW mock 的卡片路径（前端开发用） | 06§6.2 |
| 2 | `/.well-known/apple-app-site-association` | iOS Universal Links 关联文件 | 名称【推断】 |
| 3 | `/.well-known/assetlinks.json` | Android App Links 验证文件 | 名称【推断】 |
| 4 | `/license`（路由组 `(app)/(legal)`） | 许可证/合规文件路由 | 02§4.1 legal 组"1 接口" |
| 44 | `/build-info.json` | 构建信息输出（对应 web 层 build-info.json） | 03§05 |
| 45 | `/demo/notification-assets/[filename]` | 通知演示素材 | 名称【推断】 |
| 46 | `/monitoring` | 监控上报入口 | 名称【推断】 |
| 47 | `/open-app` | 打开应用/深链中转 | 名称【推断】 |

### 47 与 141 的区别（防止混层）

- **47** = Next.js `app-path-routes-manifest.json` 中的 `/route` 条目（前端 BFF/静态路由），是"128 路由"的组成。
- **141** = 客户端 OpenAPI 生成的 `/v1 /v2 /v3` 后端契约（`12_L5c` 全量清单，129 唯一路径）；另有 BFF `/api` 约 28 条在其中。两者不是同一层，不可互相替代。

---

## 04 L1 客户端外壳与进程架构（04）事实摘要

### 4.1 文件与依赖（04§01–03）

| 项 | 值 | 证据 |
|---|---|---|
| app.asar | 1,893 文件（跳过 2 个 unpacked）/208 目录/42,025,316 B | 04§01（03§04 记 1,895，差 2 即 unpacked） |
| 应用层文件 | 184（非 node_modules） | 04§02 |
| 三方依赖 | 22 包，17 个是 electron-updater 传递依赖；直接使用 zod/undici/lodash-es/set-cookie-parser/@napi-rs/lzma/eventemitter3 | 04§01 |
| 还原源码模块 | 410 个 src/+packages/ 路径（`CONCATENATED MODULE` 注释），1,712 模块打包于 app/index.js | 04§03 |
| 业务模块 | src/app/modules 27 个（shell 约 140 文件占近四成） | 04§03.2 |
| 平台适配层 | 仅 `_base` + `win32`；darwin/linux 源码被裁（CN 版权限裁剪证据） | 04§03.4 |
| 契约生成 | `contract/base.ts` → `scripts/generate.mts` → web-peer + node-adapter-peer → json-rpc-interface + cross-platform-rpc + traffic-classifier | 04§03.7 |

### 4.2 进程模型（04§04）

| 进程 | 文件 | 职责 |
|---|---|---|
| 主进程 | main/index.js → app/index.js | Electron main，所有业务逻辑，IPC 服务端 |
| 预加载 | dist/preload/desktop.cjs | Context Bridge 注入 `__DesktopWebExtendedAPI`（34 模块）+ `ClientErrorPageAPI` |
| 渲染进程 | prod.asar 的 Next.js | 跑在 `http://today-desktop.localhost` |
| 独立页面 | dist/pages/ 17 个 | 各自 preload + React 打包 |
| 原生宿主 | TodayWindowsPlatformHost.exe | 36.44 MB，经 platform-host-transport 通信，提供 ghost.* 等 |

Context Bridge 只暴露 **2** 个全局对象（`__DesktopWebExtendedAPI`、`ClientErrorPageAPI`），全部 `Object.freeze`（04§4.2、04§08）。

### 4.3 ③ 34 WebBridge 契约（04§4.3 全表）

`desktop.cjs` 的 `interfaceDefinitions` 按 A/B/C 三组列出：**A 桌面核心 14 + B debug 子模块 4 + C 平台能力 15 = 33 行**，文档标题与小结均称 **34**。

**A 组 · 桌面核心（14，面向渲染进程业务）**

| 模块 | 版本 | 方法 / 事件 |
|---|---|---|
| runtime | 0.3.0 | getRuntimeInfo |
| fileCache | 0.1.0 | open / read / beginWrite / writeChunk / commitWrite / abortWrite |
| account | 0.9.0 | signInWithOAuth / retryOAuthInBrowser / requestEmailCode + 更多（11 方法 + 6 事件） |
| shell | 0.14.0 | reportReady / getForegroundState / activate + 更多（15 方法 + 3 事件） |
| tools | 1.0.0 | getAuthorization / setAuthorization / scanFileInventory + 更多（11 方法 + 2 事件） |
| permissions | 0.2.0 | listPermissions / getPermissionInfo / performPermissionAction |
| socket | 0.4.0 | getSocketState / forceSync + 事件 receive / stateChange |
| browserViewer | 0.1.0 | connect / send / close |
| preferences | 0.2.0 | listPreferences / setPreferenceValue + 事件 changed |
| logs | 0.8.0 | push / pushMetrics / uploadLocal |
| shortcuts | 0.3.0 | listShortcuts / setShortcutBinding + 事件 changed |
| features | 0.2.0 | listFeatures / getFeature / setOverrideValue |
| record | 0.7.0 | getState / start / cancel + 5（共 8 方法） |
| update | 0.5.0 | getVersionInfo / getUpdateState / performUpdateAction |

**B 组 · debug 子模块（4，均 1.5.0；模块确切名未提取）**

| # | 版本 | 方法 | 名称线索 |
|---|---|---|---|
| B1 | 1.5.0 | getState / setEnabled / setSelection | demo（02§14.2） |
| B2 | 1.5.0 | getState / importPackage / createPreview | todayDemo（02§14.2） |
| B3 | 1.5.0 | getState / getPreset / importPreset | notificationDemo（02§14.2） |
| B4 | 1.5.0 | getState / setPreferredTransport / setOffline | socket（02§14.2） |

**C 组 · 平台能力（15，node-adapter-peer 侧，原生能力对外契约）**

| 模块 | 版本 | 方法 / 事件 |
|---|---|---|
| account | 0.2.0 | applyAccountState |
| tools | 0.1.0 | listToolRegistrations / listTools / getToolInfo |
| audio | 0.5.0 | getState / startCapture / stopCapture + 5（共 8 方法） |
| deviceConnectors | 0.1.0 | readSnapshot + 事件 changed |
| permissions | 0.3.0 | listPermissions / getPermissionInfo / performPermissionAction |
| system | 0.4.0 | getSystemInfo / getDeviceInfo / isPreventSleepWhileRunningSupported / getPreventSleepWhileRunning |
| macos | 0.6.0 | openWebAuthenticationSession / closeWebAuthenticationSession / showStatusMenu |
| windows | 0.2.0 | showStatusMenu / dismissStatusMenu |
| linux | 0.1.0 | — |
| account（二次） | 0.2.0 | getFreshAuthContext |
| tools（二次） | 0.1.0 | completeInvocation + 事件 invocationRequested / invocationCancelled / pendingInvocationResultsRequested |
| preferences | 0.2.0 | listPreferences / setPreferenceValue + changed |
| logs | 0.4.0 | push / pushMetrics / uploadLocal |
| shortcuts | 0.3.0 | listShortcuts / setShortcutBinding + changed |
| features | 0.2.0 | listFeatures / getFeature / setOverrideValue |
| **小计** | | **C 组 15；A 14 + B 4 + C 15 = 33 行** |

**结构要点（04§4.3 原文结论）**
1. 版本号即迭代热力图：shell 0.14.0、tools 1.0.0 唯二高版本；fileCache/browserViewer 0.1.0 最新。
2. A/C 同名不同物：account 0.9.0 vs 0.2.0；tools 1.0.0 vs 0.1.0——A 面向渲染业务，C 是原生能力契约。
3. 三平台契约并存（macos 0.6.0 / windows 0.2.0 / linux 0.1.0），实现层只打包 win32。

**计数核对**：文档声称 34，可数行只有 33；缺 1 个模块名（04§10 将 B 组 4 个名称列为 D 级）。待核。

### 4.4 ③ 79 IPC 通道（04§4.4 全表，15 域）

| 域 | 数 | 通道名 |
|---|---|---|
| debug | 19 | clear-all-data · get-state · open-capture-debug · open-deep-link-debug · open-devtools · open-logs-directory · open-node-devtools · open-record-debug · open-recordings-directory · open-tool-permissions · reload-main-window · reset-feature-overrides · set-environment · set-feature-override · set-node-network-inspection · set-staging-service · set-traffic-lane · trigger-required-update · upload-local-logs |
| recording-capsule | 18 | cancel · dismiss · get-state · layout · open-app · open-notes · pointer · retry · set-paused · state-changed · stop · subscribe · unsubscribe · warning-size + **4 个内部** |
| logs-debug | 7 | close · event · list-file-logs · list-targets · subscribe · unsubscribe · upload-local |
| log-upload | 7 | close · copy-id · get-state · start · state · subscribe · unsubscribe |
| tool-permissions | 6 | close · get · reset · set · set-mode · set-rejection-code |
| socket-debug | 5 | close · get-state · record · subscribe · unsubscribe |
| tools-debug | 5 | close · open-tool-permissions · record · subscribe · unsubscribe |
| rpc-debug | 4 | close · record · subscribe · unsubscribe |
| memory | 2 | sample · sample-result |
| meeting-reminder | 2 | action · changed |
| meeting-reminder-menu | 1 | action |
| desktop-update | 2 | desktop-update · desktop-update:changed |
| deep-link-debug | 2 | get-scheme · open |
| record-debug | 2 | get-defaults · trigger |
| error-page | 1 | restart |

**计数核对**：
- 表内 15 域相加 = **83**，文档称 **79**；02§14.3 口径为「19 debug + 60 business = 79」。
- 若剔除 recording-capsule 的 **4 个内部通道**，83 − 4 = **79**（本报告推断，文档未明说，但与两处口径同时吻合）。
- 文档称「44 个是调试相关」，但其括号内列举 10 个域相加 = **54**（19+7+7+5+5+4+2+2+2+1），44 与其自身列举不符。
- 业务域 = recording-capsule 18（含 4 内部）+ tool-permissions 6 + meeting-reminder 2 + meeting-reminder-menu 1 + desktop-update 2 = 29。
- 结构结论（04§4.4、§11）：**调试面大于业务面**；19 个 debug 通道含 set-environment（可切 dev/staging/prod）、open-devtools、open-node-devtools、clear-all-data；8 个调试页各有独立 preload 与 React 打包。

### 4.5 配置 / 启动 / 同步 / 安全（04§05–08 要点）

- **三环境**：apiBaseUrl dev `api.todayai.dev` / staging+prod `api.today.ai`；oidcAuthority 同 auth 域；OIDC Client ID 三值（dev 独有，CN 另有 `DESKTOP_CN_DEV_OAUTH_CLIENT_ID`）。
- **自建埋点**：PostHog `posthog.todayai.cn`、Sentry `sentry.todayai.cn`；5 组 SHADOW 常量均 undefined（影子埋点预留未启用）。
- **深链**：dev `today-canary`，staging/prod `today`；OAuth 回调 `today-connector://auth/callback`，host ∈ {connects, macos_channel}；参数 `--protocol-callback` / `--restore-protocols`。
- **数据目录**：按地区×渠道（Today / Today CN，Dev 变体），与 productName 解耦。
- **域名 33 个**：新增 `mytoday.cn` 系列（第三品牌域）与 `zzlz.gsxt.gov.cn`（企业信用查询，对应 business-license-window）。
- **六步启动**：crashMonitor → completeEarlyLaunch（可信目录五项校验）→ StartupRecovery → DesktopMainApp.create → launch → catch/recovery；46 行 main 全文已录（04§6.1）。
- **崩溃监控线格式**：`today-app-monitor-v1\n + id\n` 五类记录（context/startup/exit/handled），tmp+rename 原子写，defaultEnvironment ∈ dev|staging|prod。
- **同步策略**：文档标题称 28 个常量、正文又称 27 个；表列 21 项 + "其余 7 项" = 28。四级退避：正常 15s/60s；失败 5s 基础+5s 抖动、封顶 300s；拒绝冷却 60min；停止 24h/未认证 5min；策略服务端 60min 刷新。
- **安全**：2 个 expose 全 freeze；memory-diagnostics 不进 contextBridge；错误页 URL 必须 file: 且路径后缀 `/pages/error-page/index.html`；demo 场景隔离；深链 OAuth 回调三项校验；握手目录非符号链接+uid+mode&077==0+前缀+临时目录下；工具权限拒绝码独立通道。

---

## 05 L2 PlatformHost 原生宿主（05）事实摘要

### 5.1 性质判定与解包（05§01–03）

| 项 | 值 | 等级 |
|---|---|---|
| 性质 | **.NET 10 自包含单文件应用**（非 C++） | A |
| 证据 | 导出表 DLL Name = `singlefilehost.exe`；PDB `coreclr\windows.x64.Release\Corehost.Static\singlefilehost.pdb`；节 `.CLR_UEF`；导出 CLRJitAttachState/DotNetRuntimeInfo；内嵌 mscordac.dll；tfm net10.0 / Microsoft.NETCore.App 10.0.15 | A |
| PE 几何 | 38,211,160 B（36.44 MB）· x64 PE32+ · 9 section · 编译 2026-10-29 19:46:13 UTC · overlay 28,217,432 B · Authenticode @38,195,536 | A |
| 解包 | 纯 Node（fs+zlib）破解 singlefile manifest：offset/size/compressedSize/type/nameLen/name；**108 entry 108 成功**，解压后 30.52 MB，全 MZ 验证 | A |
| 应用代码 | ≈1.43 MB（占 3.9%）：TodayPlatformInterface.dll 907,776 B（契约）+ TodayWindowsPlatformHost.dll 521,728 B（实现）+ NAudio.Core 187,904 B（音频）+ deps.json 30,875 + runtimeconfig 374 | A |
| 命名空间 | 7 个业务模块：Account / Audio / Permissions / Platform(+StatusMenu) / System / Tools；Tools 四层 Implementations / Infrastructure / RemoteInvocation / Scripts（含 DesktopAutomation.ps1、DesktopInfo.ps1、windows-tools.json） | A |

### 5.2 ④ 45 个本地工具（05§05–08）

文档口径：**五个父分组**（标题写"五个"，表列六行）+ 30 个完整 JSON 定义 + 15 个仅字符串 ≈ 45。实际可枚举 **52 个名字**（29 ghost + 14 fs + 2 clipboard + 4 system + 2 screen + 1 battery）。02§7.2 同样标 45，但其分组数相加 29+14+2+4+2+1 = 52。**45 与两个文档自身列举均不符**，详见 06 节矛盾。

#### 5.2.1 五个父分组（05§5.1）

| parent | 文档写"已确认" | 域 |
|---|---|---|
| ghost | 17+ | UI 自动化（屏幕理解+操作执行+学习+Recipe） |
| fs | 8+ | 文件系统（受四个 root 限制） |
| clipboard | 2 | 剪贴板读写 |
| system | 4 | 应用 / Shell / 用户 |
| battery | 1 | 电源与电池 |
| screen | 2 | 屏幕读取与元素查找 |

#### 5.2.2 30 个完整定义（id / parent / description 原文，05§5.2）

| # | id | parent | description（原文） |
|---|---|---|---|
| 1 | ghost.annotate | ghost | Capture an application window and overlay labels for accessible elements |
| 2 | ghost.click | ghost | Click an accessible element or an absolute desktop coordinate. |
| 3 | ghost.context | ghost | Inspect the foreground application or a named application |
| 4 | ghost.drag | ghost | Drag from an element or coordinate to a destination in physical desktop coordinates. |
| 5 | ghost.element_at | ghost | Identify the accessible element at an absolute desktop coordinate. |
| 6 | ghost.find | ghost | Find accessible UI elements by name, native role, or application property |
| 7 | ghost.focus | ghost | Focus an existing application or a matching window. |
| 8 | ghost.ground | ghost | Locate accessible elements by description using Windows UI Automation |
| 9 | ghost.hotkey | ghost | Press a native key combination. ctrl/control, alt/option, shift and … |
| 10 | ghost.hover | ghost | Move the pointer to an accessible element or absolute desktop coordinate |
| 11 | ghost.inspect | ghost | Inspect a matching element and its native accessibility properties. |
| 12 | ghost.learn.start | ghost | Start recording real keyboard and pointer events in the current desktop |
| 13 | ghost.learn.status | ghost | Return actual native recording state and event statistics. |
| 14 | ghost.learn.stop | ghost | Stop native input recording and return observed actions as recipe steps |
| 15 | ghost.long_press | ghost | Hold a mouse button on an element or coordinate for the requested duration |
| 16 | ghost.parse_screen | ghost | Parse accessible interactive elements with Windows UI Automation |
| 17 | ghost.press | ghost | Press one native key with optional modifier keys. |
| 18 | fs.find | fs | Find files below authorized roots by wildcard name, text, or kind. |
| 19 | fs.xattr | fs | Read or modify native filesystem extended attributes. |
| 20 | fs.grep | fs | Search readable text files below authorized roots with bounded regex |
| 21 | fs.patch | fs | Apply ordered exact replacements to a UTF-8 or BOM-marked UTF-16 file |
| 22 | fs.trash | fs | Move files or directories below authorized roots to the Windows Recycle Bin |
| 23 | fs.volumes.list | fs | List mounted Windows logical drives and capacity. |
| 24 | clipboard.read | clipboard | Read clipboard text, URL, image and actual native format identifiers |
| 25 | clipboard.write | clipboard | Write plain Unicode text to the current desktop clipboard. |
| 26 | system.apps.list | system | List launchable applications in the Windows AppsFolder |
| 27 | system.shell.get | system | Discover Windows PowerShell, PowerShell 7 and available POSIX shells |
| 28 | system.user.get | system | Read the current Windows user identity and groups; SID is native |
| 29 | system.users.list | system | List local Windows user accounts with SID and profile/session |
| 30 | battery.get | battery | Read Windows AC power, battery level, charging and battery-saver state |

#### 5.2.3 仅字符串确认的 22 个（05§5.3）

| 组 | 工具 | 字符串证据 |
|---|---|---|
| ghost | scroll | #US：direction / down / amount / ctrl / shift / alt / meta |
| ghost | type | #US：ghost.type / text |
| ghost | wait | #US：ghost.wait |
| ghost | window | #US：ghost.window / output |
| ghost | read | #US |
| ghost | state | #US |
| ghost | screenshot | #US：image_width / image_height |
| ghost | recipes.list / recipes.get / recipes.create / recipes.run / recipes.delete | #US：5 个 |
| fs | list / read / write / mkdir / copy / move / stat / roots | #US：schema 全文可见 |
| screen | get / elements.find | #US |

#### 5.2.4 schema 要点（按组）

**ghost（29 个，05§6）**
- 五功能组：屏幕理解 8（screenshot/parse_screen/read/inspect/element_at/find/state/ground）· 操作执行 10（click/drag/hover/long_press/scroll/hotkey/press/type/focus/wait）· 窗口系统 3（window/context/annotate）· 学习 3（learn.start/status/stop）· Recipe 5（list/get/create/run/delete）。
- 参数契约：`ghost.drag: from_x·from_y·to_x·to_y·duration`；`ghost.long_press: button(left/middle/right)`；`ghost.scroll: direction·down·amount·ctrl·shift·alt·meta`；`ghost.press: key·modifiers`；`ghost.type: text`；`ghost.recipes.*: name·recipe_json·params`。
- 按键白名单（非透传）：修饰 Ctrl/Alt/Shift/Win；导航 Arrow×4/Home/End/PageUp/PageDown；功能 Enter/Escape/Tab/Space/Backspace/Delete/Insert；符号 Backquote/Backslash/BracketLeft/Right/Comma/Period/Quote/Semicolon/Slash/Minus/Equal；小键盘 NumpadAdd/Subtract/Multiply/Divide/Decimal/Enter；别名 Esc/PgDn/PgUp/Num + - * / .
- Recipe：存 `native-account-session`，**上限 100 条**、**4 MiB 账户会话预算**、账户切换或宿主退出即清空（不落盘）；占位符 `${var}`；schema `desktop-recipe.schema.json`。
- learn.*：后端 `windows-low-level-input-hooks`；捕获 clicks/left drags/long presses/wheel/common keys；不捕获 IME composition 与纯移动；统计字段 step_count·coverage·partial·recorded_events·droppedFrames·unknownLossEvents；需交互式桌面。
- 能力边界（原文，05§12）：UIA+Win32、仅当前未锁屏桌面、辅助功能覆盖 partial、提权/安全窗口与浏览器 URL 等待不支持、遍历 **3,000 元素**上限、Recipe 会话内存、截图前先聚焦窗口。

**fs（14 个）**
- 四个受权根：`root enum: desktop | documents | downloads | other_files`；对应环境变量 TODAY_DESKTOP_ROOT / TODAY_DOCUMENTS_ROOT / TODAY_DOWNLOADS_ROOT / TODAY_HOME_ROOT / TODAY_PLATFORM_STATE_DIR。
- 逐工具限制：`fs.list` maxDepth 1–5(默认2)·maxEntries 1–1000(默认200)·path≤4096·showHidden false；`fs.read` maxBytes 1–1,048,576(默认1MB)·encoding utf-8|base64；`fs.write` mode overwrite|append|create·内容≤2 MiB；`fs.mkdir` recursive·返回 alreadyExisted；`fs.copy` clone·recursive·overwrite false·不跟随符号链接/junction；`fs.move` overwrite false·不覆盖已存在目录；`fs.patch` edits 1–1000·文件≤2 MiB·仅 UTF-8 或 BOM-UTF-16；`fs.find` glob 展开≤128 变体；`fs.grep` 输出≤512 KiB·contextBefore/After·maxResults；`fs.trash` 仅回收站（限固定本地盘，不永久删除）；`fs.stat` 返回 accessedAt/createdAt/modifiedAt/name/path/root；`fs.xattr` 原生扩展属性；`fs.volumes.list` 逻辑盘+容量。
- 文件 kind 分类：image/document/presentation/spreadsheet/movie/music/archive/folder（扩展名表见 05§7.3）。
- 排除目录：`.git node_modules .cache bin obj .next __pycache__ $RECYCLE.BIN`；另有 .xcodeproj/.xcworkspace/Gemfile/Makefile/Podfile 用于类型判定。
- 14 条错误原文（05§7.5）：路径必须相对根 / 越界 / 跨类别 / 排除类别 / 符号链接与 junction 不可用 / 无文件系统根 / 无法安全检视 / 受权根不可回收 / 写入超 2 MiB / patch 后超 2 MiB / patch 期间文件被改 / grep 超 512 KiB / glob 超 128 / 非 UTF-8 须 base64。

**clipboard / system / battery / screen（05§08）**
- clipboard.read：文本/URL/图片/原生格式标识符；clipboard.write：仅纯 Unicode 文本（不能写图片）。
- system.apps.list：AppsFolder 可启动应用（含 package 信息）；system.shell.get：Windows PowerShell/PowerShell 7/可用 POSIX shell；system.user.get：当前用户身份+组，SID 原生；system.users.list：本地账户+SID/profile/session。
- battery.get：AC 状态/电量/充电中/节电模式。
- screen.get：屏幕读取；screen.elements.find：元素查找。
- shell 执行（05§8.5）：请求 FileName/Arguments/WorkingDirectory/Environment；返回 StandardOutput/StandardError/ExitCode；Windows Job Object；**输出≤1 MiB**；超时强杀整棵进程树（失败报 could not be cleaned up）；环境变量白名单 15 项（SystemRoot/WINDIR/ComSpec/PATH/PATHEXT/TEMP/TMP/USERPROFILE/HOMEDRIVE/HOMEPATH/LOCALAPPDATA/APPDATA/ProgramFiles/ProgramFiles(x86)/ProgramData）。

### 5.3 音频 / 权限 / 脱敏 / 边界（05§09–12）

| 域 | 事实 | 证据 |
|---|---|---|
| 双通道捕获 | 麦克风 waveInOpen/PrepareHeader/AddBuffer/Start/Reset；系统音频 loopback（output_device_*） | 05§9.1 |
| 编码存储 | audio/flac；临时 `.flac.partial`；分段 `segment-`；目录 audios/recordings；音频目录必须非符号链接且无 reparse point；归档须属当前用户 | 05§9.2 |
| 麦克风权限 | 读注册表 `...CapabilityAccessManager\ConsentStore\microphone\NonPackaged` 的 `Value`（Deny / Allow）；读不到或 Deny → "Microphone access was denied." | 05§9.3 |
| 降级状态 | 完整枚举 **18** 个状态/字段（5 个采集侧：audio.capture.failed/degraded、microphone_buffer_pressure/callback_timeout/native_call_failed；9 个 output_*：device_limit/discovery_failed/reconnecting/release_unconfirmed/temporarily_unavailable/start_failed/buffer_pressure/capture_interrupted/driver_stopped；4 个损失/继续标记：lossExtentUnknown/captureContinuing/droppedFrames/unknownLossEvents）；麦克风 5000ms 无 PCM 缓冲即超时 | 05§9.4 |
| 权限标识符 | windows_desktop / windows_documents / windows_downloads / windows_other_files / windows_shell / permissions；同意存储版本 `granted-v1`；仅支持 request 模式 | 05§10 |
| 脱敏正则（硬编码） | 规则一：URL 与本地路径 → `[redacted]`；规则二：token/authorization/password/secret 字段 → `$1=[redacted]`（原文见本表下方代码块） | 05§11.1 |
| 其他安全 | 输入清理 journal（退出释放，失败 retained for retry）；拒绝 `\\?\` 与 `\\.\` 前缀；reparse point 拒绝；账户会话 epoch 冲突作废旧会话；Job Object 进程树清理；`TODAY_NATIVE_HANDLED_FATAL_V1` 标记 | 05§11.2 |
| 能力边界原文 | "Windows backend: UI Automation and Win32 in the current unlocked desktop. Accessibility coverage is partial; elevated/secure windows and browser URL waits are unsupported. Queries use accessible names; dom_id maps AutomationId. app selects a process name, process ID, or window title. Traversal is bounded to 3,000 elements. Recipes are held in Native memory for the current account session and cleared on account changes or host exit. Screenshots focus the requested window before capture." | 05§12 |

脱敏正则原文（05§11.1）：

```
// 规则一：URL 与本地路径
(?:https?://|[A-Za-z]:[\\/]|/)[^\s]+
→ [redacted]
// 规则二：凭证类字段
(?i)(token|authorization|password|secret)\s*[:=]\s*\S+
→ $1=[redacted]
```

---

## 06 交叉核对：数字/口径矛盾清单

| # | 问题 | 文档 A 说法 | 文档 B/数据说法 | 本报告取值 | 证据 |
|---|---|---|---|---|---|
| 1 | 03 是否逐页列 81/47 | 任务描述称"逐页列" | 03 正文只有 4 行计数 + 30 opal 条；无 128 行表 | 逐页清单取自 route_chunks.tsv | 03§07；route_chunks.tsv |
| 2 | 81 页分组 | 02§4.1：public 3 / dashboard 6 / 其他 13 | manifest：public 9 / dashboard 7 / 其他 6 | 以 manifest 为准，总数 81 一致 | route_chunks.tsv |
| 3 | 47 API 构成 | 02§4.1：api/** 46 + legal 1 | 清单：/api/** 39 + 2 well-known + 6 其他 route | 47 = 39+2+6；02 的 46+1 不成立 | route_chunks.tsv |
| 4 | 128 分类口径 | L0：81 页 + 47 API | L3：87 页 + 39 API + 2 well-known | 可调和：L3 把 6 个非 api route 当页面；两者总数 128 | 03§07；06§02 |
| 5 | WebBridge 模块数 | 02/04/92 标题均称 34 | 表格实际 A14+B4+C15=33 | **33 可数 / 34 声称**，缺 1 待核 | 04§4.3；02§14.2 |
| 6 | B 组 debug 模块名 | 04§4.3 只写 debug.*(1–4) | 02§14.2 给线索 demo/todayDemo/notificationDemo/socket | 4 个名称仍 D 级 | 04§10；02§14.2 |
| 7 | IPC 通道数 | 04/02/92 称 79 | 04§4.4 表内 15 域相加 83 | 83 可数；若剔除录音胶囊 4 个"内部"通道 = 79（推断） | 04§4.4；02§14.3 |
| 8 | 调试通道数 | 04 称 44 | 其列举 10 域相加 54 | 54 有据，44 为笔误 | 04§4.4 |
| 9 | 本地工具数 | INDEX/05/02 称 45 | 05§5.3 列 22 + §5.2 列 30 = 52；02§7.2 分组 29+14+2+4+2+1 = 52 | **45 与自身列举不符；可枚举 52** | 05§5.3/§15；02§7.2 |
| 10 | 工具"仅字符串"数 | 05§15：15 个 | 05§5.3 实列 22 个名字 | 22 有据，15 为笔误 | 05§5.3/§15 |
| 11 | fs 工具命名 | 05：find/grep/xattr/trash/roots | 02§7.2：glob/search/delete/exists/recycle | 两套各 14 个，命名不同，来源待核（windows-tools.json vs #US） | 05§5/§7；02§7.2 |
| 12 | 父分组数 | 05§5.1 标题"五个父分组" | 表列 6 行（ghost/fs/clipboard/system/battery/screen） | 6 组；标题笔误 | 05§5.1 |
| 13 | 同步常数量 | 04§07 标题"28 个" | 同节后文称"27 个"；表 21 项+7 项=28 | 28 | 04§07 |
| 14 | app.asar 文件数 | 03§04：1,895 | 04§01：1,893（跳过 2 unpacked） | 1,895 = 1,893 + 2 unpacked，无矛盾 | 03§04；04§01 |
| 15 | ghost 桌面遍历上限 | 05§12 原文 3,000 | 05§13 M3 未提；无冲突 | 3,000 | 05§12 |

---

## 07 未闭合与待核（从三份文档 D 级清单合并）

| 项 | 来源 | 说明 |
|---|---|---|
| DesktopMainApp 方法清单 | 04§10 | 类定义在 index.js 末尾，方法提取正则未命中 |
| mytoday.cn 品牌归属 | 04§10 | 第三品牌域，无其他证据 |
| zzlz.gsxt.gov.cn 调用方式 | 04§10 | 只见域名，未见请求构造 |
| PACKAGED_BACKEND_LANE=undefined 语义 | 04§10 | CN 版是否不走特定后端通道未知 |
| 1,302 个三方/生成模块是否误归类 | 04§10 | 分类依据仅路径前缀 |
| 4 个 debug.* 模块确切名 | 04§10 | 与矛盾 #6 同 |
| 完整工具总数（45 是估算） | 05§14 | 30 定义 + 其余字符串；45 与 52 未闭合 |
| DesktopAutomation.ps1 正文 | 05§14 | 只确认调用方式 `-NoProfile -File -STA` |
| 108 entry 外是否遗漏 | 05§14 | offset 连续性检查发现 44 处不连续 |
| UIA 实现深度 | 05§14 | COM 直调或封装库未知 |
| 3000 元素超限行为 | 05§14 | 截断还是报错未知 |
| ghost.recipes.run 执行引擎 | 05§14 | 执行细节未见 |
| 与 deviceConnectors 完整握手 | 05§14 | #US 首字符串即 deviceConnectors，协议细节待 L1+L2 交叉 |

---

## 08 400 字摘要（可直接引用）

三份文档已逐字读完（03/04/05 全文 266/638/436 行）。03 未逐页列 81/47，清单用同包 route_chunks.tsv 补全并全数对上。①81 页分 13 组（auth9/chromeless7/dashboard7/dev1/legal6/opal30/oauth5/paywall1/public9/connector-auth1/demo3/根2），opal 30 条有原文用途。②47 API=39 条 /api/**+2 well-known+6 其他 route（非 02 的 46+1），与 141 条 /v1 契约不同层。③34 WebBridge：A14+B4+C15=33，缺 1 待核，B 组名未定；79 IPC：15 域实列 83，剔录音胶囊 4 内部=79，"44 调试"实为 54。④45 工具：六组 30 定义+22 仅字符串=52，45 与列举不符；fs 四根/2MiB/512KiB/128 变体，ghost 3000 元素、Recipe 100 条/4MiB 不落盘。另列 15 条矛盾、13 条待核。报告 C:/todaycap/spec-L0L1L2.md。
