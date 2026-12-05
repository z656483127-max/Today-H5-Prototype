# L3+L6 规格提取报告 — 前端应用层 × 云端执行层

> 提取对象：`01_规格文档/06_L3_前端应用层.html`（738 行 / 51,455 B）+ `01_规格文档/09_L6_云端执行层.html`（590 行 / 42,152 B）
> 阅读方式：两文档 **100% 逐行读完**（含 `<style>` 与 `<header>`），正文 `h2 00–10`（L3）/ `h2 00–11`（L6）全部覆盖，无跳读。
> 生成日期：2026-12-05
> 标注约定：**〔事实〕**=文档原文可查；**〔算术核对〕**=我用文档自身数字复算通过/不通过；**〔推断〕**=文档自己标注的 B/C 级或本报告加的推理（显式标注）；**〔矛盾〕**=文档内部数字/口径不一致。

---

## 0. 阅读范围、材料性质与置信边界

| 项 | L3 前端应用层 | L6 云端执行层 |
| --- | --- | --- |
| 文档标题 | L3 · 前端应用层 — Today AI 蒸馏 | L6 · 云端执行层 — Today AI 蒸馏 |
| 自述数据源 | `prod.asar` 解包 3,963 文件 · `app-path-routes-manifest.json` · i18n 三语模块（vm 求值）· chunk 名反解 · `.tckb` ZIP | `参考材料/范同伟材料/云电脑目录.html`（246 KB，`<script id="data">` 内嵌 JSON 目录树） |
| 判据 | 路由来自官方 manifest；文案来自 i18n 模块实际求值；包名来自 chunk 文件名；**所有文案均为原文引用** | 全部来自目录树节点的 `n`(名称) / `s`(字节) / `l`(符号链接目标) / `c`(子项数) |
| 完备度（自评） | **82%** | **55%**（结构层 95%，逻辑层 ~10%） |
| C 盘接触 | 0 次写入 | 0 次写入、零工具安装 |
| **材料硬边界** | 128 个 `.map` 全为空壳 → **代码无法还原到源码级**，只做结构与文案 | 目录树**只有四个字段，没有第五个字段是"内容"** 〔L6 §09〕 |

**读这两份文档必须先接受的两个前提：**
1. L3 给的是"**界面在说什么**"（1740 条原文文案 + 128 路由 + 目录结构），不是"代码怎么写"。
2. L6 给的是"**机器上有什么**"（路径、字节数、子项计数），不是"**它怎么判断、什么时候用哪个能力**"〔L6 §11 四〕。

---

# 第一部分：L3 前端应用层

## 1.1 打包基线与唯一可行的反解路径

| 项 | 值 | 出处 |
| --- | --- | --- |
| `prod.asar` 大小 | 63,950,872 B（= 60.99 MiB；文档标"60.99 MB"，实为 MiB 换算，见 §4 矛盾 C7） | L3 §01 |
| 解出文件 | 3,963 个 / 59.70 MB / 0 失败 | L3 §01 |
| 外置 unpacked | 955 个 / 54.87 MB（chunks / media / fonts） | L3 §01 |
| chunk 总数 | 2,504（server + ssr + client 三处） | L3 §01 |
| 构建器 | Next.js **Turbopack** | L3 §01 |
| source map | **128 个 `.map` 全为 53 字节空壳**：`{ "version": 3, "sources": [], "sections": [] }` → 实质零 source map | L3 §1.1（红框） |

〔事实〕因此 L3 **放弃 IL 级代码反混淆**，改走结构与文案还原，结论是"结果反而更完整"〔L3 §1.1〕。

**替代路径（本层方法论核心）**：Turbopack 把源码路径写进了 chunk 文件名。两种命名规则〔L3 §1.2 代码块〕：

```
# 带源码路径（可读）
apps_web_src_lib_auth-service-request_ts_0kf4n2cyl6y8y._.js
     → apps/web/src/lib/auth-service-request.ts
packages_api-client_src_generated_zod_gen_ts_1-l1r05_miy5h._.js
     → packages/api-client/src/generated/zod/gen.ts
# API 路由的 server action（路径完全可读）
0hyf_app_api_today-pages_v2_briefs_[briefId]_schedule_route_actions_0cykmq_tjl0sm.js
     → app/api/today-pages/v2/briefs/[briefId]/schedule/route.ts
# 纯 hash（无路径信息）
0-4v5oewnw044.js
```

〔事实〕结果：**129 个 src 模块路径 + 9 个内部包名被完整反解**〔L3 §1.2〕。

---

## 1.2 128 条路由的三种口径与最终分解（含算术自证）

### 三个口径并存（文档自己列出并定论）

| 口径 | 组成 | 出处 |
| --- | --- | --- |
| L0 初读 | 128 条（81 页面 + 47 API） | L3 §02 绿框"矛盾 01" |
| **本轮精确分类** | **87 页面 + 39 API + 2 `.well-known`** | L3 §02 绿框 |
| 其他流传 | "108"（只数 `page.tsx`）、"50+"（不完整统计） | L3 §02 绿框 |

〔事实〕**总数 128 经三次独立验证一致**〔L3 §02〕。

### 〔算术核对〕我把 19 个分组行全部相加 = 128 ✓；页面 87 ✓；API 39 ✓

- 页面（非 API、非 well-known）：30+9+9+7+7+7+7+5+3+3 = **87** ✓
- API：13+5+4+4+4+2+2+5 = **39** ✓
- `.well-known`：**2** ✓
- 合计 87+39+2 = **128** ✓

〔矛盾〕**L3 §02 末句"合计：87 条页面路由 + 39 条 API 路由 = 128"是算术笔误**（87+39=126）。同节绿框与我的分组求和都证明正确式是 **87+39+2=128**。以 §02 绿框为准。

### 分组全表（19 组，逐组照录）

| # | 分组 | 条数 | 内容（原文） | 类别 |
| --- | --- | --- | --- | --- |
| 1 | `(app)/(main-app)/(opal)` | **30** | **核心应用**。内部代号 opal | 页面 |
| 2 | API: today-pages | 13 | **今日页/简报/卡片的全部接口** | API |
| 3 | `(app)/(auth)` | 9 | 登录、注册、找回密码、2FA、回调 | 页面 |
| 4 | `(app)/(public)` | 9 | 落地页、下载、分享、候补名单 | 页面 |
| 5 | `(app)/(authenticated-chromeless)` | 7 | 无边框视图：feed、预览、设置面板 | 页面 |
| 6 | `(app)/(dashboard)` | 7 | 账号、管理、legacy 设备管理 | 页面 |
| 7 | `(app)/(legal)` | 7 | 隐私、条款、许可、支持、个人信息 | 页面 |
| 8 | other | 7 | `_global-error` / `_not-found` / `_msw-tckb` 等 | 页面 |
| 9 | `(app)/(oauth)` | 5 | OAuth 同意、选账号、选组织 | 页面 |
| 10 | API: auth | 5 | token / userinfo / session / 转接 | API |
| 11 | API: `__tck` | 4 | TCK 内部（测试路径） | API |
| 12 | API: public | 4 | APK 下载、钉钉申请、iOS 内测 | API |
| 13 | API: widgets | 4 | TCK 正式路径 | API |
| 14 | today-demo | 3 | 演示场景 | 页面 |
| 15 | `.well-known` | 2 | `apple-app-site-association` / `assetlinks` | 静态 |
| 16 | API: live-widgets | 2 | 实时卡片 + regenerate | API |
| 17 | API: ws | 2 | ws-ticket / registry/devices | API |
| 18 | `(app)/(dev)`·`(paywall)`·`(connector-auth)` | 3 | 各 1 条 | 页面 |
| 19 | API: chat-file·chat-image·feature-flags·recordings·token | 5 | 各 1 条 | API |

**结构读法（据上表）**：87 页面里 opal 核心占 30（34.5%）；剩余 57 页分布为 认证 9 / 公开 9 / 无边框 7 / 后台 7 / 法务 7 / 错误与开发态 7 / OAuth 5 / 演示 3 / 单页 3。**API 39 条里 today-pages 一组占 13（33%）**——今日页/简报/卡片是后端最重的业务面〔L3 §06.3 亦印证〕。

---

## 1.3 87 页面的分组结构（页面族与产品含义）

〔事实〕文档只逐页列了 opal 30 页（§2.1），其余 57 页仅到"组 + 一句话功能"粒度。这是本层在页面维度上的**已知缺口**（见 §5）。基于 §02 分组与 §3.3 目录树，87 页可分为 9 个页面族：

| 页面族 | 条数 | 代表路由/能力 | 产品含义 | 出处 |
| --- | --- | --- | --- | --- |
| 核心应用（opal） | 30 | `/today` `/chat` `/memories` `/tasks` `/health` `/browser` `/rapport` | 助理主界面全部功能 | L3 §2.1 |
| 认证 | 9 | 登录/注册/找回/2FA/回调 | 账号入口 | L3 §02 |
| 公开/增长 | 9 | 落地页、下载、分享、候补名单 | 获客与分发 | L3 §02 |
| 无边框视图 | 7 | feed、预览、设置面板 | 桌面端嵌入式面板形态 | L3 §02 |
| 后台/管理 | 7 | 账号、管理、legacy 设备管理 | "legacy 设备管理"= 多设备旧版兼容 | L3 §02 |
| 法务/支持 | 7 | 隐私、条款、许可、支持、个人信息 | 合规面 | L3 §02 |
| OAuth | 5 | 同意、选账号、选组织 | 企业/组织级授权 | L3 §02 |
| 错误/开发态 | 7 | `_global-error` `_not-found` `_msw-tckb` 等 | `_msw-tckb` = 前端 MSW mock TCK 卡片 | L3 §02、§6.2 |
| 演示/单页 | 6 | today-demo ×3、dev、paywall、connector-auth 各 1 | 演示与付费墙 | L3 §02 |

**三个值得单列的结构信号：**
1. **今日页三版并存**：`/today`、`/today-v3`、`/today/v1` 三条路由 + 各自 loading 组件〔L3 §2.1、§08 M2〕。→ "保留旧版兼容、v3 是新方向、`/today` 是当前默认"〔L3 §2.1 紫框〕。
2. **`/rapport`（亲密度）单独成页**〔L3 §2.1〕→ "关系"被当成一等公民，不是附属功能；且是付费理由（见 §1.6.7）。
3. **`(app)/(authenticated-chromeless)` 一组 7 页** → 桌面端"无边框"形态（feed、预览、设置面板），说明同一前端有"整窗"和"嵌入面板"两种壳。

---

## 1.4 opal 30 个核心页面逐页（含文案域映射）

〔事实〕表为 L3 §2.1 全文照录（路径 / 功能 / 对应 i18n 域）：

| # | 路径 | 功能 | i18n 域 |
| --- | --- | --- | --- |
| 1 | `/` | 主页 | today |
| 2 | `/today` | 今日页 | today · dayInProgress |
| 3 | `/today-v3` | 今日页 v3（新版本） | today |
| 4 | `/today/v1` | 今日页 v1（旧版本） | today |
| 5 | `/chat` | 对话 | chat（217 条） |
| 6 | `/memories` | 记忆总览 | memory（124 条） |
| 7 | `/memories/[...id]` | 记忆详情 | memory |
| 8 | `/memories/audio-notes` | 录音笔记 | audioNotes（84 条） |
| 9 | `/memories/audio-notes/[recordingId]` | 单条录音 | audioNotes |
| 10 | `/memories/phone-calls` | 通话记录 | **phone-calls** |
| 11 | `/memories/phone-calls/[callId]` | 单条通话 | **phone-calls** |
| 12 | `/diaries` | 日记列表 | memory.diaries |
| 13 | `/diary/[date]` | 按日期的日记 | memory.diaries |
| 14 | `/tasks` | 任务列表 | task（63 条） |
| 15 | `/tasks/new` | 新建任务 | task |
| 16 | `/tasks/[id]` | 任务详情 | task |
| 17 | `/tasks/routines/[id]` | 任务下的定时 | routines |
| 18 | `/routines` | 定时任务列表 | routines（33 条） |
| 19 | `/routines/[id]` | 定时任务详情 | routines |
| 20 | `/ongoing` | 进行中 | — |
| 21 | `/ongoing/[id]` | 进行中详情 | — |
| 22 | `/calendar` | 日历 | — |
| 23 | `/health` | 健康主页 | **health（283 条，最大域）** |
| 24 | `/health/signals` | 健康信号 | health |
| 25 | `/health/reports` | 健康报告 | health |
| 26 | `/health/notes/[id]` | 健康笔记 | health |
| 27 | `/browser` | 浏览器（代操作） | browserUse（64 条） |
| 28 | `/profile` | 个人资料 | agentProfile（81 条） |
| 29 | `/profile/about` | 关于助理 | agentProfile |
| 30 | `/rapport` | **亲密度** | agentProfile.rapport* |

**30 页的结构统计（L3 §2.1 紫框原文结论）**：记忆相关 6 个（memories ×4 + diaries ×2）、任务相关 5 个（tasks ×4 + routines ×2 有重叠）、健康 4 个、今日页 3 个版本并存。

〔矛盾/缺口〕上表出现 `phone-calls` 域，但 L3 §4.1 的"24 域"清单里**没有** `phone-calls`（见 §4 矛盾 C3）。且 20–22 号（`/ongoing`、`/calendar`）标注"无 i18n 域"——这三页的文案来源未交代。

---

## 1.5 文案结构：1740 条 / 24 域（算术自证）

〔事实〕**1740 条完整界面文案，4 种语言版本（en / zh / zh-Hant / ja），全部通过 vm 沙箱求值提取成功**〔L3 §04 绿框〕。文档原话：**"代码可以压缩，但文案不会——1740 条文案等于一份完整的界面功能说明书。"**

### 〔算术核对〕19 行相加 = 1740 ✓；19 行 = 24 个域 ✓

| # | 域 | 条数 | 内容 | 是否在 §05 有原文详解 |
| --- | --- | --- | --- | --- |
| 1 | **health** | **283** | 健康数据、基线对比、报告分析 | 否（D 级：只提 key 结构与少量样本） |
| 2 | **chat** | **217** | 对话、附件、语音、反馈、任务状态 | 是 §5.6 |
| 3 | **connectors** | **157** | 连接器、自定义 MCP、平台依赖 | 是 §5.9 |
| 4 | **memory** | **124** | 记忆、文件、文件夹、日记、反思 | 是 §5.4 |
| 5 | **pricing** | **123** | 套餐、订阅、账单、支持、社区 | 是 §5.8 |
| 6 | **settings** | **120** | 设置、能力、后台优化、注销 | 是 §5.11 |
| 7 | common | 118 | 通用按钮与提示 | 否 |
| 8 | **onboarding** | **97** | **欢迎页、命名、连接引导、隐私承诺** | 是 §5.1/§5.2 |
| 9 | audioNotes | 84 | 录音笔记 | 否 |
| 10 | **agentProfile** | **81** | **助理人格、亲密度、日记** | 是 §5.5 |
| 11 | **browserUse** | **64** | **浏览器代操作、接管、不确定状态** | 是 §5.7 |
| 12 | task | 63 | 任务生命周期 | 是 §5.12 |
| 13 | channels | 36 | 聊天工具接入（微信） | 是 §5.10 |
| 14 | routines | 33 | 定时任务 | 是 §5.12 |
| 15 | skills | 29 | 技能体系 | 是 §5.12 |
| 16 | dayInProgress | 23 | 今日数据来源 | 是 §5.3 |
| 17 | download · devices | 37 | 下载页 / 设备管理 | 否 |
| 18 | today | 18 | 今日页 | 否 |
| 19 | waitlist · thanks · permissions · language · public | 33 | 杂项 | 否 |

**域数换算**：17 个单域行 + 第 17 行含 2 域 + 第 19 行含 5 域 = **24 个域** ✓；条数合计 **1740** ✓。〔算术核对通过〕

**结构结论**：文案量前 6 名（health 283 / chat 217 / connectors 157 / memory 124 / pricing 123 / settings 120）= **1024 条 = 全部文案的 58.9%**。→ 产品的界面重心依次是 **健康 > 对话 > 连接器 > 记忆 > 商业 > 设置**，而不是"今日页"（today 仅 18 条）。这个排序和"今日页是卖点"的直觉相反，值得记录。

---

## 1.6 13 个域原文级产品事实（L3 §05 全量提取）

> 本节所有引号内文字均为 i18n key 的原文值（文档明示"所有文案均为原文引用"，判据 A 级）。key 名照录，便于回查。

### 1.6.1 onboarding — 它自己写的价值主张（§5.1）

| key | 原文 |
| --- | --- |
| `welcomeTitleLine1` | 这是你的 Today， |
| `welcomeTitleLine2` | **懂你所想，为你先行。** |
| `welcomeAppsTitle` | 太多信息？Today 帮你处理 |
| `welcomeAppsEyebrow` | **支持连接 70+ 应用** |
| `welcomeMemoryTitle` | **有记忆的 Today，越用越懂你** |
| `welcomeProactiveTitle` | **不用开口，Today 会主动帮你** |
| `welcomeProactiveMessage` | 14:00 你有一个面试，我已经准备好了你需要问的问题。 |
| `welcomeSummaryLead` | 「Today」会主动了解你的 |
| `welcomeSourceEmails` / `welcomeSourceHealth` / `welcomeSourceMeeting` / `welcomeSourceProject` | 3 封新邮件 · 健康洞察 · 会议提醒 · 文档有更新 |

〔事实〕**三条价值主张，文档判定其自排序为：连接（70+应用）→ 记忆（越用越懂）→ 主动（不用开口）**〔L3 §5.1〕。
〔提示〕"70+ 应用"是宣传口径；§5.3 实际列名的具体产品约 20 个（见 1.6.2），两者是"连接器总数 vs 举例"的关系，文档未展开。

### 1.6.2 onboarding — 三条硬约束（它自己承认的，§5.2）

| key | 原文 | 含义（文档判定） |
| --- | --- | --- |
| `connectorsContinueAtLeastTwo` | **连接 2 个以继续** | 必须连 2 个连接器才能完成引导 |
| `connectTitleLatest` | **我需要了解你，才能帮到你。** | 不给数据就不开工 |
| `notificationsKeepMeAwakeWorkingWithout` | **通知能让我在后台为你工作——没有通知的话，我基本就…** | 没有通知权限，它承认自己"基本就废了" |

〔事实〕**"主动"这个卖点的物理前提 = ① 至少两个数据源 ② 后台通知权限；缺任何一条就做不到，这是它主动能力的真实边界——不是模型能力问题，是权限和数据源问题**〔L3 §5.2 红框〕。

### 1.6.3 dayInProgress — 六类数据来源完整清单（§5.3）

| 来源 | 描述 | 接入产品 |
| --- | --- | --- |
| **日历** | 会议、预约和全天日程 | Google · Outlook · Apple · Android |
| **对话** | 你告诉 Today 的安排、提醒和截止事项 | 与 Today 的对话 |
| **健康与运动** | 起床、睡眠和完成的训练 | Apple 健康 · Garmin · WHOOP · Oura |
| **邮件与消息** | 预订、截止事项和需及时处理的消息 | Gmail · Outlook · Apple Mail · Slack |
| **提醒与待办** | 定时提醒和到期事项 | Apple 提醒事项 · Todoist · Asana · ClickUp |
| **工作事项** | 跟进、截止和付款期限 | HubSpot · Notion · Linear · QuickBooks |

原文：`sourcesDescription` = **"Today 会从你连接的服务和对话中，整理出今天需要留意的安排。"**
〔事实〕文档定性：**"是检索与汇整，不是推断"**；"它看不到你没连的东西"——与 L2 的 fs 只有四个根、ghost 只有当前桌面是同一种边界〔L3 §5.3 黄框，含跨层互引〕。

### 1.6.4 memory — 记忆系统机制（§5.4）

| key | 原文 |
| --- | --- |
| `aboutUser` | 关于用户 |
| **`aboutSpark`** | **关于 Spark**（助理也有自己的记忆） |
| `aboutUserTitle` | 我对你的了解 |
| `aboutNamedUserTitle` | 我对 %s 的了解 |
| `moreKnowsAboutBetterHelps` | %s越了解你，就越能帮到你。 |
| `giveSomethingWorkMoreKnowsBetter` | 给%s一些可参考的信息。它知道得越多，就越能帮到你。 |
| `hereSEverythingAboutGrowsEvery` | 这里记录着关于%s的一切，并会随着每次聊天不断丰富 |
| `sMemoryTakingShape` | %s的记忆正在成形… |
| `todaySDailyLog` | 今天的每日记录 |
| `diaries` / `highlights` / `reflect` | 日记 / 摘要 / **反思** |
| **`nextReflectTonightAround3Am`** | **下次反思：今晚约 3 点。** |
| `recentActivities` / `fullChangeLog` | 最近动态 / **完整变更记录** |
| `videosAudioArchiveFilesArenT` | 不支持视频、音频和压缩包文件 |
| `eachFileMustUnder100mb` | 每个文件必须小于 50MB |

〔事实〕两条最关键（L3 §5.4 紫框原文）：
1. **夜间反思机制**：凌晨 3 点左右整理白天积累 → "记忆系统"而非"记忆存储"的分界。
2. **双向记忆**：`aboutUser`（关于你）+ `aboutSpark`（关于自己）→ "它不只记你，也记自己"。

〔矛盾〕key 名 `eachFileMustUnder100mb`（100MB）与原文值"每个文件必须小于 **50MB**"不一致〔L3 §5.4 表内〕。以**原文值 50MB** 为准，key 名是历史遗留。（新增矛盾，见 §4 C8）

### 1.6.5 agentProfile — 人格与亲密度（§5.5）

| key | 原文 |
| --- | --- |
| `agentNameDialogue` | 你好。初次见面，第一个问题——**你想给我取个什么名字？** |
| `agentNameSurpriseMe` | 随便取一个 |
| `character` / `myCharacter` | 性格 / 我的性格 |
| `describeHowAgentShouldSoundBehave` | 描述你希望助理如何说话和表现。留空可清除。 |
| `dailyAffirmationTo` | 给%s的每日寄语 |
| **`rapportTitle`** | **亲密度** |
| `rapportCurrentPointsCaption` | 当前积分 |
| `rapportGrowthSectionTitle` | 如何积累 |
| **`rapportJourneySectionTitle`** | **我们的旅程** |
| `rapportPoints` | %s 积分 |
| `withUserSince` | 从%2$s起陪伴%1$s |
| `mHereSEverythingAboutMe` | 我是%s，这是关于我的一切。我会随着我们的每次聊天不断丰富 |

**机制读法**：命名（首次见面即索名）→ 性格可自定义 → 亲密度有积分（当前积分/如何积累/我们的旅程）→ "从X起陪伴Y"做时间锚。→ 关系被量化 + 时间化，是留存设计而非功能设计。

### 1.6.6 chat — 两个关键反馈机制（§5.6）

| key | 原文 |
| --- | --- |
| **`wasInformationAccurate`** | **信息准确吗？** |
| `accurate` · `inaccurate` · `partlyHelpful` · `notHelpful` · `notSure` | 准确 · 不准确 · 部分有用 · 没有帮助 · 不确定 |
| **`wasTimingRight`** | **发送时机合适吗？** |
| `wellTimed` · `poorlyTimed` | 时机合适 · 时机不合适 |
| `memoryUpdatedFromChat` | **记忆已更新：%s** |
| `fromTask` | 来自任务：%s |
| `taskStarted` / `taskCompleted` / `taskFailed` / `taskStopped` | 任务已开始 / 已完成 / 失败 / 已停止：%s |
| `reactionUsingBrowser` | 正在使用浏览器 |
| `reactionCelebrate` / `GotIt` / `Heart` / `LookingIntoIt` / `ThumbsUp` / `Wave` | 庆祝 / 收到 / 爱心 / 正在查看 / 点赞 / 挥手 |
| `thoughtWhile` | 已思考 |
| `ideasTitle` / `ideasMenuTitle` | 灵感 / 获取灵感 |

〔事实〕L3 单独标出：**"它把'时机'当成独立维度让用户评价"**——一般产品只问 accuracy，它多问 timing，说明团队清楚"主动推送说对了但说错时候 = 没说"；与 L2 的 `briefs/[briefId]/schedule`（每条简报单独设推送时间）同一套思路〔L3 §5.6 绿框〕。
另：`memoryUpdatedFromChat` = "记忆已更新：%s" → **对话中每次记忆写入对用户可见**，是记忆系统的可解释性设计。

### 1.6.7 pricing — 三档套餐与"记忆是付费墙"（§5.8）

| 套餐 | 价格 | 权益（原文） |
| --- | --- | --- |
| **Free** | — | 基础使用 |
| **Pro** | **7 天免费试用** | ① 日常个人事务使用前沿模型 ② **完整的长期记忆** ③ 每日简报与主动跟进 ④ 定时与即时任务 |
| **Ultra** | 更大用量 | ① 包含 Pro 全部权益 ② 复杂任务优先执行 ③ 更大的每月用量池 ④ 长时任务更大容量 ⑤ 优先支持与新功能抢先体验 |

关键两条：
- `onboardingProBenefit2` = **"完整的长期记忆"** → 〔事实〕**"记忆是付费墙"**；免费用户拿"会话内记忆"，Pro 才拿"跨会话长期记忆"〔L3 §5.8 红框，与 L2 的 `native-account-session` 互引〕。
- `settingsPlanProLockedSub` = **"已达用量上限，升级后立即恢复"** → 用量是第二道锁。

### 1.6.8 connectors — 平台绑定与跨设备依赖（§5.9）**（④ 云端与本地的关键证据源）**

| 原文 | 含义 |
| --- | --- |
| `connectorWorksWindowsUseInstallToday` = 仅适用于 Windows %s，请在 Windows 电脑上安装 Today 后使用。 | 连接器按 **OS 绑定** |
| `connectorWorksMacosUseInstallToday` = 仅适用于 macOS %s，请在 Mac 上安装 Today 后使用。 | 同上 |
| `connectorWorksIphoneSUseInstall` = 仅适用于 iPhone 的 %s，请在 iPhone 上安装 Today 后使用。 | 同上 |
| `connectorWorksAndroidSBuiltUse` = 仅适用于安卓的 %s，请在安卓设备上安装 Today 后使用。 | 同上 |
| `connectorWorksLinuxUseInstallToday` = 仅适用于 Linux %s，请在 Linux 电脑上安装 Today 后使用。 | 同上 |
| **`accessedThroughKeepOnlineStayConnected`** | **%s 通过 %s 访问，请保持该设备在线。** |
| `allDevicesOffline` | **所有设备都已离线** |
| `availableNowButNotAlways` | 当前可用，但无法保证一直可用 |
| `cloud` | **云端** |

〔事实〕这 5 条 OS 变体 + "请保持该设备在线" + "所有设备都已离线" + "云端"这个值，共同证明：**云端助理的能力有一部分是"经由用户自己的设备"访问的，设备离线则能力不可用**。这是 ④ 的第一号证据（详见第三部分 3.3）。

**自定义 MCP（完整认证方式，§5.9 表 2）**：`customMcpAuthApiKeyHeader` = API key header · `customMcpAuthBearerToken` = Bearer token · `customMcpAuthCustomHeaders` = 自定义 header · `customMcpAuthNone` = 无需认证 · `customMcpDeleteConfirmMessage` = "删除后 Today 将无法再使用这个 MCP 的工具，需要时可以重新添加。" · `customMcpAcknowledge` = **"我已了解风险并选择继续"**（风险确认门）。

### 1.6.9 channels — 聊天工具接入（微信）（§5.10）

| key | 原文 |
| --- | --- |
| `channelsWhereWeTalk` | 我们聊天的地方 |
| `connectMessagingPlatformsChatAgent` | 连接消息平台，与你的助理聊天 |
| **`connectWechat`** | **连接微信** |
| `scanQrCodeWechatLinkAccount` | 使用微信扫描二维码以关联账号。发送任意消息即可开始。 |
| `scanQrCodeQuicklyDueIts` | 二维码有效期有限，请尽快扫码。微信版本需升级至 4.1.8.106。 |
| **`whereReachFirst`** | **主动消息也会在这里推送给你。** |
| `defaultChannel` | 默认聊天工具 |
| `weWonTAbleChatAnymore` | 我们将无法再在 %s 上聊天。 |

CN 专属变体：`capabilitiesChatAppsSubtitle` = "在微信、Discord、Telegram 中使用 Today"，`#cn` 版 = **"在微信中使用 Today"**。
〔事实〕**主动消息的投递终点是聊天工具（微信），不是 App 内**——`whereReachFirst` = "主动消息也会在这里推送给你"。这与 1.6.2 的"通知权限是主动能力前提"互为补充：**一条走系统通知，一条走微信**。

### 1.6.10 settings — 系统能力清单（§5.11）

| key | 原文 |
| --- | --- |
| `capabilitiesSectionTitle` | 能力与连接 |
| `capabilitiesChatAppsTitle` / `Subtitle` | 连接聊天工具 / 在微信、Discord、Telegram 中使用 Today |
| `capabilitiesConnectorsSubtitle` | 让 Today 获取信息、执行操作 |
| **`capabilitiesDevicesSubtitle`** | **云电脑、手机和其他设备** |
| `capabilitiesSkillsSubtitle` | 管理 Today 可使用的技能 |
| `allowUnrestrictedBackgroundData` | 允许无限制后台数据 |
| `allowUnrestrictedBatteryUsage` | 允许无限制电池使用 |
| `accessibility` | 辅助功能 |
| `chooseHowTodayStartsGlobalVoice` | 选择 Today 启动全局语音录制的方式 |
| `accountDataWillPermanentlyDeletedCan` | 你的账号、聊天记录、记忆、任务，以及从已连接应用同步的所有数据都将被永久删除，且无法恢复。 |

**关键**：`capabilitiesDevicesSubtitle` = **"云电脑、手机和其他设备"** → **云电脑在前端被作为一个"设备"类别暴露**，与手机并列。这是 ④ 的第二号证据：在用户心智里，云端是一台"设备"，不是一个服务。

### 1.6.11 task / routines / skills（§5.12）

| 域 | 关键条目（原文） |
| --- | --- |
| **task** | 待办 / 进行中 / 已完成 / 失败 / 待处理 · 规划 · 需求 · 执行过程 · 任务结果 · 今天 / 昨天 / 近 7 天 / 更早 · "「%s」可以为你做的事" · "试试这些任务" |
| **routines** | 定时任务 · 进行中 / 已停用 / 已暂停 / 已过期 / 运行中 · 指令 · 执行时间 · 最近任务 · "创建定时任务来自动处理你的任务" |
| **skills** | 活跃技能 · 官方 / 社区 / 自制 · 授权 / 未授权 · **"此技能依赖这些连接应用。"** · "当你的助理学会新能力后，技能会显示在这里。" |

〔事实〕**skills 的"此技能依赖这些连接应用"是三层架构的直接证据：连接器（数据源）→ 技能（工作流，显式声明依赖）→ 卡片（呈现）**，与 L0 从 TCK 契约读出的三层分离吻合〔L3 §5.12 青框，跨层互引〕。

---

## 1.7 TCK 卡片系统（§06）

### 1.7.1 卡片包格式 `.tckb` = ZIP，6 个文件（§6.1）

```
format.json              ← 格式版本
manifest.json            ← 卡片清单
widget.mjs               ← 卡片组件代码（ESM）
widget.css               ← 卡片样式
widget.properties.css    ← 属性面板样式
integrity.json           ← 完整性校验
```

〔事实〕样本 5–8 KB；**38 个测试样例在 `packages/today-widget-runtime/src/testing/tckb/`，文件名是 base64url 编码的内容哈希**〔L3 §6.1〕。

### 1.7.2 两套并行路由（§6.2）

| 路径 | 用途 |
| --- | --- |
| `/api/widgets/v1/[hash]/{bundle.tckb, widget.mjs, widget.css, widget.properties.css}` | **正式路径** |
| `/api/__tck/v1/widgets/[hash]/{同上}` | **内部/测试路径** |
| `/_msw-tckb/[hash]` | MSW mock（前端开发用） |
| `/api/live-widgets/v1/widgets/[widgetId]` | 实时卡片实例 |
| `/api/live-widgets/v1/widgets/[widgetId]/regenerate` | **重新生成** |

（`bundle.tckb` 是 ZIP 分发包；`widget.mjs/css` 是同一包的三件散件——**同一卡片有两种取法：打包取与按件取**，这是性能与缓存策略的痕迹。）

### 1.7.3 today-pages/v2 全部 13 条 API（§6.3）

| 路由 | 作用 |
| --- | --- |
| `GET/POST /api/today-pages/v2/batches` | 批次列表 |
| `/batches/[batchId]` | 单批次 |
| `/batches/[batchId]/read` | 标记已读 |
| `/briefs` | 简报列表 |
| `/briefs/generate` | **生成简报** |
| `/briefs/preferences` | 简报全局偏好 |
| **`/briefs/[briefId]/enabled`** | **单条简报开关** |
| **`/briefs/[briefId]/preference`** | **单条简报偏好** |
| **`/briefs/[briefId]/schedule`** | **单条简报推送时间** |
| `/card-feedback/options` | 卡片反馈选项 |
| **`/widgets/[widgetId]/not-interested`** | **不感兴趣** |
| `/widgets/[widgetId]/adjust` | **调整卡片** |
| `/widgets/[widgetId]/reports` | 卡片报告 |

〔事实〕文档判定（黄框原文）："克制机制是逐条的，但都由用户主动设置"；"先推 → 用户标记 → 系统记住 → 下次不推"；**"这套机制的问题是'先推'——用户必须被打扰一次，才有机会关掉它。"**〔L3 §6.3〕

---

## 1.8 目录结构与数据层（§03、§07）

### 1.8.1 九个内部 packages（§3.1）

| 包名 | 职责（文档据 chunk 内容与命名判断） |
| --- | --- |
| **today-widget-runtime** | **TCK 卡片运行时**。含 client/server-timing、testing/tckb（38 个测试样例） |
| **today-client-cards** | 客户端卡片渲染。含 `src/react_adapters.ts` |
| **platform-interface** | 跨端接口契约（与 L2 的 `TodayPlatformInterface.dll` 同源） |
| **api-client** | API 客户端。`src/generated/zod/gen.ts` — 由 OpenAPI 生成 |
| **realtime-contract** | 实时通信契约。`src/socket.ts` |
| analytics | 埋点。`src/bus.ts` · `src/bus/points.ts` |
| i18n-patch | 文案补丁层。`locales/en.json` |
| opal-shell-geometry | 外壳几何计算（窗口布局） |
| utils | 通用函数 |

另有 2 个 `@todayai-labs` 包（§3.2）：`@todayai-labs/i18n`（基础文案，**4 语言：en / zh / zh-Hant / ja**）、**`@todayai-labs/tck-bundle-format`（TCK 包格式定义）**。→ 9 + 2 = 11 个内部包〔L3 §10〕。

### 1.8.2 `apps/web/src` 目录树（§3.3，129 个可反解模块）要点

- `app/` = 路由（87 页面 + 39 API）；`components/` 通用组件；`data/` 数据访问；`features/` 按业务域切分 → **四层分明，标准大型 Next.js 组织**〔L3 §3.3 青框〕。
- **`file-preview` 支持 6 种渲染器**：epub / latex（含 math）/ markdown / media / pdf / text → "能预览电子书、数学公式，不只是普通文档"〔L3 §3.3〕。
- **`features/settings/modules/` 四模块**：channels / debug / devices / connectors（细分 custom-mcp、detail）→ 连接器管理是设置里最重的一块〔L3 §3.3〕。
- 其他值得记的节点：`features/dingtalk-cli-permission/page`（钉钉 CLI 权限页，见第三部分 3.5）、`features/browser-viewer/browser-session-events`、`features/phone-calls/components/{detail,list,route-gate}`、`features/connects/lib/{connector-accounts,connector-backend-consent}`、`components/channel-icon`、`components/connector-icons`、`opal-atoms/{segmented-control,segmented-tabs}`、`opal-routines/routine-detail-page`、`app-common/crash-system-state`、`pay/`。

### 1.8.3 数据层与 API 分层（§07）

| 模块 | 职责 |
| --- | --- |
| `data/agent/keys` | 助理数据的缓存键 |
| `data/memories/api` | 记忆 API 封装 |
| `data/model-services/api + hooks` | **模型服务**：api 与 hooks 成对 |
| `data/profile/hooks` | 个人资料 hooks |

〔事实〕`api + hooks` 成对 = 标准 React Query / SWR 模式：api 负责请求，hooks 负责缓存与状态〔L3 §7.1〕。

**39 条 API 分组（§7.2，〔算术核对〕13+5+4+4+4+2+2+2+3 = 39 ✓）**：today-pages/v2 13（batches/briefs/card-feedback/widgets）· auth 5（`[...all]` / token / userinfo / desktop-session(+callback)）· `__tck/v1` 4 · public 4（android-apk-download / dingtalk / ios-early-access / registration-waitlist）· widgets/v1 4 · live-widgets/v1 2 · ws 2 · chat-file·chat-image 2（`[...path]` 代理）· feature-flags·recordings·token 3。

〔事实〕**唯一的实时通道**：WebSocket 走 `/api/ws/ws-ticket` 取票，`/api/ws/registry/devices` 做设备注册；契约在 `packages/realtime-contract/src/socket.ts`〔L3 §7.3〕。→ ④ 的第三号证据：**设备注册是服务端一等对象**。

---

## 1.9 本层自评：M1–M4、D 级 8 项、完备度 82%（§08、§09、§10）

| 指标 | 值 |
| --- | --- |
| 完备度 | **82%**（路由 100%、文案 100%、目录结构 90%、TCK 格式 85%） |
| 路由 | 128 / 128（100% 分类） |
| i18n | 1740 × 3 语言全部提取（与 §04 的"4 语言"存在矛盾，见 C2） |
| 内部包 | 9 + 2 = 11 全部识别 |
| 源码模块反解 | 129 个 |
| 证据等级 | A 级 6 · B 级 1 · C 级 0 · D 级 8（全部隔离在 §09） |
| 标记数 | 4（配额上限 5） |
| C 盘接触 | **0 次写入** |

**四条标记（M1–M4，原文要点）**：
- **[M1] 用 i18n 作为唯一的界面文案源**：位置 `i18n-patch` + `@todayai-labs/i18n`；支持 `#cn` 区域变体（如 `supportSubmit#cn`）；A 级（4 语言键完全一致）。
- **[M2] 今日页三版并存而非替换**：`/today` `/today-v3` `/today/v1` 同时存在；代价 = 三份代码同时维护 + i18n 域共用产生歧义；A 级。
- **[M3] 缺少"免费用户记忆能力"的明确边界说明**：pricing.i18n 只有定性词"完整的长期记忆"，未说 Free 保留多久/多少条；B 级，实际限制可能在服务端。
- **[M4-它] 主动能力的物理前提被写进引导流程**：必须 ≥2 连接器 + 通知权限；意味着它把"主动"定义为"基于已连接数据源的定时汇整"，而不是"推断"；A 级。

**D 级 8 项（明确不可知）**：各 chunk 实际业务逻辑（平均行长 2000–15000 字符、无 source map）· Free 记忆限制数值 · "反思"实际执行内容（知 3 点执行，不知整理什么）· briefs 生成算法（服务端）· today-v3 与 /today 差异 · TCK 卡片生成方式 · `@todayai-labs/tck-bundle-format` 完整规范 · health 283 条具体文案（未全文 dump）。

**本层四结论（§10 紫框）**：① 价值主张"连接→记忆→主动"，且主动的物理前提被自己写进引导；② 记忆有夜间反思 + 双向记忆；③ 把"时机"当独立维度（先推再让你关）；④ 记忆是付费墙。

---

# 第二部分：L6 云端执行层

## 2.1 环境基线（§01）

| 项 | 值 | 出处 |
| --- | --- | --- |
| 系统 | **Debian GNU/Linux 12 (bookworm)** | L6 §01 |
| 内核 | `5.10.134-013.10.1.kangaroo.al8.x86_64` | L6 §01 |
| 内核来源 | **`kangaroo.al8` = 阿里云自研内核代号（Anolis / Alibaba Cloud Linux 8）** | L6 §01 |
| 规模 | **14,613 目录 · 128,657 文件 · 3,093 符号链接 · 3.88 GiB** | L6 §01 |
| 本材料覆盖 | 根目录展开 4 层：1,495 目录 / 3,344 文件 / 1,439 链接（**约 10% 可见**） | L6 §01 |
| 根目录条目 | 24 个（20 实体 + 4 符号链接：`bin→usr/bin`、`lib→usr/lib`、`lib64→usr/lib64`、`sbin→usr/sbin`） | L6 §01.1 |
| 时区 | `/etc/localtime → Etc/UTC` | L6 §01 |
| 机器标识 | `/etc/machine-id` 33 字节 | L6 §01 |

### 2.1.1 根目录 24 条目的关键结构（§1.1）

| 目录 | 子项 | 说明（原文要点） |
| --- | --- | --- |
| `app/` | 2 | **业务代码**：`dist/egress/local-mitm-proxy.js` 36,529 B + 空的 `scripts/` |
| `artifacts/` | 0 | 空 |
| `boot/` | 0 | 空（说明不是 UEFI 启动或未挂载） |
| `code/` | 0 | **空 —— 用户代码区，新建即空** |
| `etc/` | **153** | 系统配置 |
| `home/` | 2 | `user/` + 另 1 个 |
| `lost+found/` | 0 | ext 文件系统标准目录 |
| `media/ mnt/ srv/` | 0 | 空 |
| **`opt/`** | **9** | **核心组装区** |
| `proc/ sys/ run/` | — | 虚拟文件系统 |
| `root/` | 7 | root 家目录（**含 AWS 凭据缓存**） |
| `tmp/` | 9 | **含 `task-agent-runs/`** |
| `usr/` | 10 | 系统程序 |
| `var/` | 11 | **含 `lib/sandbox/`** |
| `workspace/` | 0 | **空 —— 另一个工作区** |

〔事实〕三个空目录 `/code`、`/workspace`、`/artifacts` 都是"通常有内容"的位置（用户代码挂载点、工作目录、产物输出）——**"三个都空，说明这个快照是在任务执行前抓的，或者任务用完即清"**；而 `/tmp/task-agent-runs/01a2116a-834e-7e26-a2a4-6b92ab0b4e76/work/` 存在但空 → **"确实跑过任务，但工作目录被清理了"**〔L6 §01 青框〕。

---

## 2.2 microsandbox 机制（§02，本层最重要发现）

> 〔事实〕文档定性：**"云端不是一台普通 Linux 机器——它有一层专门的沙箱隔离系统，名字叫 `microsandbox`。"**〔L6 §02 绿框〕

### 2.2.1 完整组件清单（§2.1，8 行照录）

| 路径 | 大小 | 作用 |
| --- | --- | --- |
| `/etc/profile.d/microsandbox-env.sh` | 3,538 B | 环境变量注入脚本 |
| `/etc/profile.d/sandbox-storage-env.sh` | 43 B | 存储路径环境变量 |
| `/etc/systemd/system-preset/00-microsandbox.preset` | 79 B | systemd 预设（服务启用策略） |
| `/usr/libexec/microsandbox/setup-network.sh` | 1,961 B | **网络配置脚本** |
| `/usr/local/bin/msb-provision-runner` | 577 B | **provision 运行器**（msb = microsandbox） |
| `/usr/lib/tmpfiles.d/provision.conf` | 851 B | provision 阶段的临时文件规则 |
| `/opt/sandbox/bin/` | 6 个 | **工具白名单 wrapper**（见 2.2.2） |
| **`/var/lib/sandbox/`** | 3 子目录 | **沙箱状态根**（见 2.2.3） |

〔算术核对〕文档 §10 结论一说的"**6 个组件**（环境脚本 2 + 网络脚本 1 + provision 运行器 1 + tmpfiles 规则 1 + systemd 预设 1）"与上表前 6 行完全对应 ✓；后 2 行（wrapper 目录、状态根）被单独计入"隔离手段"而非"组件"。

### 2.2.2 六个工具 wrapper = 白名单（§2.2）

| wrapper | 大小 | 判断 |
| --- | --- | --- |
| `uv` | 717 B | Python 包管理器 |
| **`pnpm`** | **4,368 B** | **最大，说明逻辑最复杂**（可能有缓存重定向、store 路径改写） |
| `agent-browser` | 728 B | 浏览器自动化入口 |
| `npm` | 141 B | 极短，纯转发 |
| `pip` | 137 B | 极短，纯转发 |
| `pip3` | 137 B | 同上 |

〔事实 + 推断〕文档 B 级推理（黄框原文）：**"137 / 141 字节的脚本，只够写一行 shebang + 一行 exec"**（举例 `#!/bin/sh\nexec /usr/local/bin/uv pip "$@"`）；**"而 pnpm 的 4,368 字节，是一般 shell 脚本的 30 倍"** → **"它一定在做路径改写、缓存重定向、store 隔离之类的事"**；结论 **"它不让用户的包管理器随意写文件系统，而是通过 wrapper 把写操作收拢到受控路径"**。
〔事实〕`/opt/sandbox/bin` 与 `/usr/local/bin` 的关系：**`/usr/local/bin` 通过符号链接指向它们**〔L6 §10 M2 "依据"〕——即 PATH 上的 `npm/pip/pnpm` 被透明接管。

### 2.2.3 `/var/lib/sandbox/` —— 状态根（§2.3）

```
/var/lib/sandbox/
├── durable/     c=5   ← 持久化区（5 个子项，未展开）
├── manifests/   c=0   ← 空（清单，当前无内容）
└── state/       c=0   ← 空（运行时状态，当前无内容）
```

〔事实 + 缺口〕**`durable/` 有 5 个子项但未展开 —— "这是我们最想知道的内容"**；"durable = 持久的"，配合 L4 发现的"Recipe 只存在会话内存，退出即清空"，**"这里很可能就是'什么东西能跨会话存活'的真实答案所在。但目录树没展开它。这是个明确的缺口。"**〔L6 §2.3 紫框，含跨层互引〕

### 2.2.4 envd —— 23 MB 环境守护（§2.4）

| 路径 | 大小 | 说明 |
| --- | --- | --- |
| **`/usr/bin/envd`** | **22,979,504** | **23 MB —— E2B 风格的环境守护进程** |
| `/usr/bin/docker-entrypoint.sh` | 388 B | 容器入口脚本 |
| `/tmp/start.sh` | 30 B | 启动脚本（极短） |

〔事实 + 推断（B 级）〕**"`envd` 这个二进制名是 E2B（e2b.dev）开源沙箱平台的标准组件"**——沙箱内守护进程，负责接收外部指令、执行命令、传文件、开端口；结合 `docker-entrypoint.sh` + `microsandbox` + `envd` **三件套** → **"这套云端不是自建裸机，是基于容器化沙箱平台（E2B 或同构方案）搭建的"**；证据等级 **B 级**（文件名和大小强烈指向，但没有代码直接证明）〔L6 §2.4 青框〕。

### 2.2.5 microsandbox 机制归纳（据以上四表）

| 层 | 手段 | 证据 |
| --- | --- | --- |
| ① 环境注入 | `microsandbox-env.sh` 3,538 B + `sandbox-storage-env.sh` 43 B（`profile.d`） | §2.1 |
| ② 网络出口 | `/usr/libexec/microsandbox/setup-network.sh` 1,961 B；另有 `/app/dist/egress/local-mitm-proxy.js` 36,529 B（出口代理，待确认） | §2.1、§03 红框 |
| ③ 供给编排 | `msb-provision-runner` 577 B + `tmpfiles.d/provision.conf` 851 B + systemd preset 79 B | §2.1 |
| ④ 工具入口收拢 | `/opt/sandbox/bin/` 6 个 wrapper，`/usr/local/bin` 符号链接指向；pnpm 4,368 B 做路径/缓存改写 | §2.2、§10 M2 |
| ⑤ 状态根 | `/var/lib/sandbox/{durable,manifests,state}` | §2.3 |
| ⑥ 运行时守护 | `envd` 23 MB（E2B 风格）+ docker-entrypoint + `/tmp/start.sh` | §2.4 |

〔事实〕**机制定性（M4-它 原文）**：**"隔离靠'白名单 + wrapper'，不靠'权限封死'"**；**"不是'什么都干不了'的强隔离，是'能干但被引导'的软隔离"**；配合 `sudo` 存在（`/etc/sudoers.d` 2 项），**"隔离强度需要实测"**〔L6 §10 M4-它〕。

〔边界（必须写死）〕**"microsandbox 具体怎么隔离" = 不能知道**（只有文件名和大小）〔L6 §9.1〕。上面的六层是"**结构上有什么**"，不是"**策略上怎么判**"。注意 `/usr/share/doc` 585 包中含 sudo / iptables / nftables / openssh-server / libapparmor1 / libselinux1 / pam（安全类 17 个，§7.2）——**安全组件齐全，但"是否启用、规则如何"目录树给不出**。

---

## 2.3 `/opt` 九个子项 —— 核心组装区（§03）

| 目录 | 子项 | 作用 |
| --- | --- | --- |
| `corepack/` | 2 | Node 包管理器 shim |
| **`managed-cli/`** | **21** | **11 个办公套件 CLI**（见第 2.4 节） |
| `mitmproxy/` | 7 | **逆向工具（非产品）** |
| `npm-cache/` | 3 | npm 缓存（预置） |
| `pnpm-store/` | 1 | pnpm 存储（预置） |
| **`runtime-extra/`** | 1 | **`agent-browser-real` 19.9 MB** |
| **`sandbox/`** | 1 | **工具白名单 wrapper** |
| **`today/`** | 1 | **官方技能**（见第 2.5 节） |
| `yarn-v1.22.22/` | 6 | Yarn 1.x 完整包 |

〔事实〕**必须区分两个"mitm"**（§03 红框原文）：
- `/opt/mitmproxy/`（7 子项）= **逆向者装的抓包工具**；证据：`/usr/local/bin/mitmdump` 和 `mitmproxy` 都指向 `/opt/mitmproxy/bin/`，产品不会自带。
- `/app/dist/egress/local-mitm-proxy.js`（36,529 B）= **不同路径**，`egress` = 出口，`/app` 是业务代码目录 → **"很可能是产品自己的出口代理，不是逆向工具"**；文档标 **C 级待确认**（"可能是产品出口层，也可能是逆向脚本"）〔§9.2〕。

---

## 2.4 11 个办公 CLI（§04）——逐列名称 + 能力

### 2.4.1 共同形态（原文）

〔事实〕**"全部采用「小 wrapper + 大 real 二进制」双文件模式"**〔L6 §04 前言〕。即每个 CLI 在 `/opt/managed-cli/` 下有一对文件：一个几百字节~十几 KB 的启动壳（wrapper）+ 一个 MB~百 MB 的真实二进制（real）。

### 2.4.2 逐列清单（10 个有名者，原文表照录 + 能力可见粒度）

| # | CLI | wrapper | real | 文档推断对象（原文） | **能力（文档可见粒度）** |
| --- | --- | --- | --- | --- | --- |
| 1 | `bdpan` | 13,070 | 17,514,680 | **百度网盘** | 文档只给"百度网盘"这个对象；**具体命令能力未给**。wrapper 是所有 CLI 中最大 → 推断"可能内嵌少量逻辑（配置文件处理？）"（§4.2） |
| 2 | `dws` | 418 | 61,365,768 | **钉钉**（DingTalk Workspace） | 对象=钉钉工作台；能力未给。real 61 MB。前端另有 `features/dingtalk-cli-permission/page` 与 `/api/public/dingtalk`（见 3.5） |
| 3 | `getnote` | 1,518 | 7,852,032 | 得到 / 笔记类 | 对象推断为"得到/笔记类"，能力未给；wrapper 1,518 B 属"较长"档 |
| 4 | `gh` | 552 | 41,083,040 | **GitHub CLI** | 对象=GitHub 官方 CLI；能力未给。wrapper 552 B "略长，可能带 ARCH 判断"（§4.2） |
| 5 | `lark-cli` | 407 | 49,176,738 | **飞书**（Lark） | 对象=飞书；能力未给。wrapper 407 B "极简，纯 exec 转发" |
| 6 | `linear-cli` | 423 | **168,254,397** | **Linear** | 对象=Linear（项目管理）；**real 最大（160 MiB）**，文档注"**最大，绑了整套运行时**" |
| 7 | `m365` | 898 | **—** | **Microsoft 365** | **唯一目录形态，不是二进制**——完整 Node.js 项目（见 2.4.3）。能力证据最强：`allCommandsFull.json` 1.16 MB 命令定义 |
| 8 | `tmeet` | 1,433 | 10,096,824 | **腾讯会议** | 对象=腾讯会议；能力未给 |
| 9 | `wecom-cli` | 815 | 11,601,048 | **企业微信** | 对象=企业微信；能力未给。wrapper 815 B "带环境注入" |
| 10 | `wps365-cli` | 3,981 | 10,698,936 | **WPS 365** | 对象=WPS 365；能力未给。wrapper 3,981 B "最长之一，可能有较多路径/环境处理" |

**能力一列的诚实结论**：**本层材料对 10 个 CLI 的能力只到"对应哪个办公平台"这一级**，没有任何一个给出"支持哪些命令/动作"。唯一例外是 M365——它有完整的命令清单文件，但**文件内容未被提取**（只有字节数）。若要"逐 CLI 能力清单"，本层材料不足，需补 `manifest`/命令清单类文件（§11 建议同理）。

### 2.4.3 Microsoft 365 是唯一例外（§4.1）

```
/opt/managed-cli/managed-cli-microsoft365/   c=16
├── .devcontainer/   c=2
├── .devproxy/       c=4
├── dist/            c=19
├── docs/            c=1
├── node_modules/    c=358    ← 完整的 npm 依赖树
├── scripts/         c=1
├── .mocharc.json            213 B   ← Mocha 测试配置
├── allCommands.json      195,895 B   ← 命令清单
├── allCommandsFull.json 1,161,965 B  ← 完整命令定义（1.16 MB）
├── csom.json              21,752 B   ← Client-Side Object Model
├── Dockerfile              1,916 B
├── LICENSE                 1,036 B
├── npm-shrinkwrap.json   351,910 B
├── package.json           13,386 B
└── README.md               7,741 B
```

〔事实〕**"M365 不是二进制，是一个完整的 Node.js 项目源码包——带 node_modules、带 Dockerfile、带 .devcontainer、带测试配置、带 npm 锁文件"**；`allCommandsFull.json` 1.16 MB 是完整命令定义（"Microsoft 官方 CLI for Microsoft 365 是开源的"）→ **"这个 CLI 是直接拿了 Microsoft 的开源项目 + 完整依赖打包进来的"**〔L6 §4.1 绿框〕。

### 2.4.4 〔算术核对〕第 11 个 CLI：文档说 11 个，只列了 10 个——差额可被算术证明

- 文档口径：标题、header、§00、§03 表、§04 标题、§10 结论三全部写 **"11 个办公 CLI"**。
- §04 表实际只有 **10 行**（bdpan / dws / getnote / gh / lark-cli / linear-cli / m365 / tmeet / wecom-cli / wps365-cli）；§4.2 wrapper 表同样 10 行。
- `/opt/managed-cli/` 的 `c = 21`〔§03〕。
- 若按文档自述的"双文件模式"：9 个非 M365 CLI × 2 = 18，加 M365 目录 1 = **19**；要凑到 **21**，必须再加**一对 wrapper+real**。
- 即 **21 = 10 对（20）+ 1 个目录（m365）** → **11 个 CLI**。

**结论**：**"11"这个数字与 c=21 自洽（〔算术核对〕通过），但 §04 的枚举表缺 1 个 CLI**（缺的那 1 个应有 wrapper+real 两个文件）。它的名字/平台在本层材料里**没有出现**——待核，不可猜。

### 2.4.5 wrapper 尺寸 → 逻辑复杂度（§4.2）

| wrapper | 大小 | 文档推断 |
| --- | --- | --- |
| lark-cli | 407 | 极简，纯 exec 转发 |
| dws | 418 | 同上 |
| linear-cli | 423 | 同上 |
| gh | 552 | 略长，可能带 ARCH 判断 |
| wecom-cli | 815 | 带环境注入 |
| m365 | 898 | 带 NODE_PATH 设置 |
| tmeet | 1,433 | 较长 |
| getnote | 1,518 | 较长 |
| wps365-cli | 3,981 | 最长之一，可能有较多路径/环境处理 |
| bdpan | 13,070 | 最长，可能内嵌少量逻辑（配置文件处理？） |

（`m365` wrapper 898 B 与 `managed-cli-microsoft365/` 目录并存：前者是入口，后者是被执行体。）

---

## 2.5 技能系统 —— 34 + 34（§05）

| 路径 | 子项 | 性质 |
| --- | --- | --- |
| `/opt/today/official-skills/tree/` | **34** | **官方技能目录（系统装）** |
| `/opt/today/official-skills/manifest.json` | 169,803 B | **166 KB 官方技能清单** |
| `/home/user/.today/skills/` | **34** | **用户技能目录（用户装）** |
| `/home/user/.today/.scheduler-write-probe` | 2 B | **调度器写权限探针** |
| `/etc/npmrc.todayai-labs` | 141 B | 私有 npm registry（技能来源？） |

〔事实 + 缺口〕**"两个 34 都是 `k=[]` —— 只有计数，没有展开子项名字"**；**"有一个 166 KB 的 manifest.json。如果拿到这份清单，34 个技能是什么、各自做什么、权限边界在哪——全在里面。目录树只告诉我们'有 34 个'，没告诉我们'是哪 34 个'。"**〔L6 §05 红框〕

**两个 34 的关系（§5.1，三种假设 + 文档自评概率）**：① 用户目录是官方目录的副本（复制/软链）→ **高**；② 用户装同样的 34 个 → 中；③ 纯巧合 → 低。**"无法在本层证实"**。

**`.scheduler-write-probe`（2 B）的机制含义（§5.2 青框）**：`scheduler` + `write` + `probe` → **"系统在启动时或运行中会验证'调度器能不能写用户技能目录'。写不了就说明权限配置有问题。"** → **"这是一个健康检查机制——它在自检'我还能不能写文件'。这是生产系统才会做的事。"**

---

## 2.6 双浏览器栈（§06）

| 组件 | 大小 | 作用 |
| --- | --- | --- |
| `/usr/lib/chromium/chromium` | **296,696,664** | **296 MB 完整 Chromium** |
| `/usr/lib/chromium/resources.pak` | 20,368,647 | Chromium 资源包 |
| `/usr/lib/chromium/icudtl.dat` | 10,824,576 | ICU 国际化数据 |
| `/usr/lib/chromium/libVkLayer_khronos_validation.so` | 23,230,920 | **Vulkan 验证层**（GPU 加速相关） |
| `/opt/runtime-extra/agent-browser-real` | **19,947,680** | **19.9 MB 浏览器自动化驱动** |
| `/opt/sandbox/bin/agent-browser` | 728 | wrapper |
| `/usr/bin/Xvfb` | 2,057,824 | **虚拟 X 显示器** |
| `/usr/bin/xvfb-run` | 5,696 | Xvfb 启动包装 |
| **`/usr/share/doc/today-browser-stealth/`** | — | **自定义 deb 包 —— 反检测浏览器** |
| `/etc/chromium/` + `/etc/chromium.d/` | 1 + 5 | Chromium 系统配置 |

〔事实〕完整链路（§06 紫框图）：

```
Xvfb（虚拟显示器）
    ↓
Chromium 296 MB（真实浏览器）
    ↓
agent-browser-real 19.9 MB（自动化驱动）
    ↓
agent-browser wrapper 728 B（入口）
    ↓
today-browser-stealth（反检测补丁）
```

**"这不是'用 headless 抓个网页'。这是一套完整的、带反检测的、能在虚拟显示器上跑真实浏览器的自动化栈。"**〔L6 §06 紫框〕

---

## 2.7 多媒体与文档工具链（§07）

### 2.7.1 二进制确认

| 路径 | 大小 | 用途 |
| --- | --- | --- |
| `/usr/bin/ffmpeg` | 293,288 | 音视频转码 |
| `/usr/bin/ffprobe` | 187,336 | 媒体信息探测 |
| `/usr/bin/ffplay` | 145,816 | 播放（GUI） |
| `/usr/bin/sox` | 76,152 | 音频处理 |
| `/usr/bin/pdftotext` | 51,648 | PDF 转文本 |
| `/usr/bin/pdftoppm` | 35,168 | PDF 转图片 |
| `/usr/bin/convert` | 25 | → alternatives 指向 ImageMagick（24 B） |

### 2.7.2 包级别证据（`/usr/share/doc` 585 个包）

| 类目 | 数量 | 关键包 |
| --- | --- | --- |
| **多媒体** | 30 | ffmpeg · imagemagick(-6) · sox · libavcodec59 · libavfilter8 · libavformat59 · libx264 · libx265 · libvpx7 · libaom3 · libopus0 · libflac12 · libmp3lame0 · libass9 · libplacebo208 · librav1e0 · libsvtav1enc1 |
| **文档/字体** | 10 | poppler-utils · libpoppler126 · fonts-noto-cjk · fonts-dejavu-core · fontconfig |
| **开发** | 65 | build-essential · cmake · gcc-12 · g++-12 · libllvm15 · python3.11(-dev) · python3-numpy · python3-scipy · python3-pydub · python3-venv · git · git-lfs · openssl · zlib1g-dev |
| **安全** | 17 | sudo · iptables · nftables · openssh-server · openssh-client · libapparmor1 · libselinux1 · pam |
| **桌面 X11** | 33 | libgtk-3-0 · libgl1-mesa-dri · libvulkan1 · libwayland-* · x11-utils · dbus-* · libx11-6 |
| **网络** | 15 | bind9-* · netcat-openbsd · wget · curl · nfs-common · rpcbind · chrony |

### 2.7.3 六个"意外"的包（§7.3）

| 包 | 为什么意外 |
| --- | --- |
| **`libz3-4`（23 MB）** | **微软的 SMT 求解器**。用于形式化验证、约束求解。装在通用云端沙箱里，说明可能有结构化推理/求解的用途 |
| **`libpocketsphinx3`** | **PocketSphinx 语音识别**。配合 `libsphinxbase3`。说明有离线语音识别能力 |
| `libpydub` | Python 音频处理库（配合 sox/ffmpeg） |
| **`openssh-server`** | **SSH 服务端**。不只是客户端——这台机器可以被人 SSH 进来 |
| **`today-browser-stealth`** | **非官方包名**——自定义 deb，反检测浏览器补丁 |
| `mediainfo` + `libmediainfo0v5` | 专业媒体元数据读取 |

### 2.7.4 开发侧工具清单（§7.4）

```
编辑器/查看：vim vim-common vim-runtime less tree file
搜索：     ripgrep fd-find fzf
工具：     jq rsync socat lsof unzip zip zstd xz-utils patch
构建：     build-essential cmake gcc g++ make pkg-config
版本：     git git-lfs
进程：     procps lsof
```

---

## 2.8 守护进程与任务执行（§08）

### 2.8.1 today-daemon（§8.1）

| 路径 | 大小 | 说明 |
| --- | --- | --- |
| **`/usr/local/bin/today-daemon`** | **8,388,770** | **8.39 MB 主守护进程** |
| `/etc/supervisor/conf.d/today-daemon.conf` | 533 B | supervisor 配置 |
| `/etc/supervisor/supervisord.conf` | 1,178 B | supervisor 主配置 |
| `/etc/default/supervisor` | 244 B | supervisor 默认参数 |
| `/var/log/today-daemon.stdout.log` | 401 B | 标准输出（很小，说明启动后没多少输出或已轮转） |
| `/var/log/today-daemon.stderr.log` | 308 B | 错误输出（同样很小） |
| `/var/log/today-fc-bootstrap.log` | 897 B | **fc = ？bootstrap 日志**（文档未解） |
| `/var/log/supervisor/supervisord.log` | 1,109 B | supervisor 自身日志 |

〔事实〕日志都很小（308–1,109 字节）→ "要么刚启动不久，要么日志被清理过，要么它本来就很少输出"；配合 `/tmp/task-agent-runs/` 只有一个 uuid 且 `work/` 空 → **"这个快照更像是'刚启动完、跑过一个任务、清理了工作区'的状态"**〔L6 §8.1〕。

### 2.8.2 任务执行痕迹（§8.2）

```
/tmp/task-agent-runs/
└── 01a2116a-834e-7e26-a2a4-6b92ab0b4e76/
    └── work/   c=0   ← 空

/tmp/start.sh          30 B
/var/lib/sandbox/durable/   c=5（未展开）
```

〔事实〕跨层对上（§8.2 绿框）：`task-agent-runs` 目录名直接对应 L5 拿到的实时事件 `task.run.tool_started` / `tool_completed` / `agent_turn_completed` / `completed` / `failed` → **"`task-agent-runs` = 「任务 → agent → 多次运行」。每次任务执行在 `/tmp/task-agent-runs/<uuid>/` 下开一个沙盒工作区，结束后清理。"** → **"这是 L5（接口契约）和 L6（物理落点）第一次完全对上。"**〔L6 §8.2〕

---

## 2.9 本层的信息天花板（§09）——必须写死

〔事实〕`云电脑目录.html` 是**目录树扫描，不是代码审计**，只有四个字段：

| 字段 | 含义 |
| --- | --- |
| `n` | 名称 |
| `s` | 字节大小 |
| `l` | 符号链接目标 |
| `c` | 子项数量 |

**"没有第五个字段是'内容'。"**〔L6 §09〕

### 2.9.1 明确不可知（8 项，原文照录）

| 想知道什么 | 能不能知道 |
| --- | --- |
| 34 个技能分别叫什么 | **不能**（tree 和 skills 都 k=[]） |
| 166 KB manifest.json 里写了什么 | **不能** |
| today-daemon 的内部逻辑 | **不能**（8.39 MB 二进制，无内容） |
| microsandbox 具体怎么隔离 | **不能**（只有文件名和大小） |
| `/var/lib/sandbox/durable` 那 5 项是什么 | **不能**（未展开） |
| agent-browser 怎么驱动浏览器 | **不能** |
| 11 个 CLI wrapper 的实际内容 | **不能**（只有大小） |
| `/tmp/task-agent-runs` 里跑过什么任务 | **不能**（work/ 是空的） |

### 2.9.2 能确认的结构层（A/B/C 分级，原文）

**A 级（11 项）**：跑在 Debian 12 + 阿里云内核 · 有 microsandbox 隔离层（6 组件）· 有 11 个办公 CLI（wrapper+real）· 有 34+34 技能（目录形态）· 有完整 Chromium + Xvfb + 自动化驱动 · 有反检测浏览器补丁 · 有完整多媒体链 · 有 SSH 服务端 · 有 SMT 求解器（Z3）· 有离线语音识别（PocketSphinx）· 任务执行在 `/tmp/task-agent-runs/<uuid>/work/`。
**B 级（3 项）**：基于 E2B 风格平台（envd 23 MB）· pnpm wrapper 做了路径改写 · 两个 34 是官方目录副本。
**C 级（1 项）**：`/app/dist/egress/local-mitm-proxy.js` 的用途。

〔矛盾/口径〕§09.2 的 A 级"11 个办公 CLI"与 §04 只列 10 个（见 2.4.4）——同一处矛盾在本层出现两次。
〔数字核对〕§11 说"证据等级 A 级 11 · B 级 4 · C 级 1 · D 级 8"，但 §09.2 表里 B 级只有 3 项（表内第 12–14 行）、A 级 11 项、C 1 项。B 级差 1 项（可能把 §2.4 的"E2B 风格"之外的某项重复计），见 §4 矛盾 C6。

---

## 2.10 本层自评（§10、§11）

| 指标 | 值 |
| --- | --- |
| 完备度 | **55%**（结构层 95%，逻辑层 ~10%） |
| 覆盖范围 | 14,613 目录中的 1,495（10%）已展开，但**关键路径全部命中** |
| 证据等级 | A 级 11 · B 级 4 · C 级 1 · D 级 8（全隔离在第 09 节） |
| 标记数 | 4（配额上限 5） |
| C 盘接触 | 0 次写入 |
| 装了什么 | **零**（只用 Node 内置 fs） |

**四条标记**：**[M1] 技能是文件系统实体目录，不是配置项**（假设技能可像软件包一样安装/替换/版本化；代价：用户写权限 = 技能扩展权限）· **[M2] 用 wrapper 收拢包管理器写权限**（假设不能信任包管理器；代价：维护面变大）· **[M3] 缺少"任务执行后保留什么"的可见证据**（work/ 空，删/归档/留存看不出；B 级）· **[M4-它] 隔离靠"白名单 + wrapper"，不靠"权限封死"**（软隔离；配合 sudo 存在，强度需实测）。

**四结论（§11 紫框）**：① 云端不是一台 Linux 机器，是带隔离层的执行环境（E2B 风格，不是自建裸机）；② **双执行环境确认为真，两边能力不重叠，两套独立执行栈**；③ **11 个办公 CLI 是"买来的"，不是自研**（与 L5 的 Composio / Terra 托管同一逻辑：能力靠采购）；④ 信息天花板是硬的：能看结构，看不到判断。

**对下一步的两条具体建议（§11 黄框）**：① 拿 `/opt/today/official-skills/manifest.json`（166 KB，可同时补"34 个技能是什么"与"两个 34 是否副本"）；② 拿 `/var/lib/sandbox/durable/` 的 5 个子项（"什么东西能跨会话存活"的唯一线索）。**"这两样都在同一台云电脑上。如果那个沙箱还在，用 cat 就能拿到。"**

---

# 第三部分：④ 云端执行与本地的关系

> 本节是对两文档**交叉合成**。凡跨层（L2/L4/L5）引用，均注明"**文档自述互引，本次未复读对应文档**"，不与本文已核实事实混级。

## 3.1 四个平面（据 L3/L6 直接证据）

```
┌─ 本地设备（用户机器） ───────────────────────────────┐
│  外壳 + 前端（L3 前端随 prod.asar 发布，具体外壳见 L1 未复读）│
│  · 无边框面板 (authenticated-chromeless) 7 页        │
│  · 连接器宿主：OS 绑定 5 类（Win/Mac/iPhone/Android/Linux）│
│  · 桌面 GUI 自动化：ghost 30 工具（L6 §06 互引 L2）    │
│  · 聊天工具入口：微信（扫码，版本 ≥4.1.8.106）          │
└───────────────┬─────────────────────────────────────┘
                │ ｜39 条 API + 唯一 WS 通道（ws-ticket / registry-devices）
                │ ｜128 路由（87 页面）
┌───────────────┴─ 服务端 / 控制面（L5 层，本次未复读）──┐
│  账号/鉴权(5) · today-pages/v2(13) · widgets/live-widgets │
│  简报生成与推送计划 · 记忆长期化（Pro）· 设备注册表        │
└───────────────┬─────────────────────────────────────┘
                │ ｜envd（E2B 风格）+ today-daemon(supervisor)
┌───────────────┴─ 云端沙箱（L6）───────────────────────┐
│  Debian 12 + microsandbox 软隔离                       │
│  · 浏览器栈：Xvfb + Chromium296MB + agent-browser19.9MB│
│  · 办公 CLI 11 个（managed-cli：10 对 + m365 目录）      │
│  · 技能 34+34 + manifest 166KB                         │
│  · 多媒体/文档：ffmpeg/sox/poppler/imagemagick/Z3/ASR   │
│  · 每任务工作区 /tmp/task-agent-runs/<uuid>/work/      │
│  · 持久根 /var/lib/sandbox/durable（5 项，未展开）      │
└────────────────────────────────────────────────────────┘
                │ ｜TCK 卡片（.tckb 6 文件 / widget.mjs）
┌───────────────┴─ 呈现面（L3 §06 / L4 互引）────────────┐
│  今日页 3 版 · 卡片反馈（not-interested/adjust/reports） │
└────────────────────────────────────────────────────────┘
```

## 3.2 关系一：能力互补、不重叠（最强证据）

〔事实〕**桌面端（L2）：`TodayWindowsPlatformHost.exe` 36 MB，30 个 ghost 工具操作 Windows GUI。云端（L6）：Chromium 296 MB + agent-browser 19.9 MB + Xvfb + today-browser-stealth，操作浏览器。两边能力不重叠，是两套独立的执行栈。**〔L6 §11 二〕
〔事实〕L6 §06 紫框补充：**"配合 L2 发现的桌面端 ghost 30 个工具（操作 Windows GUI），形成了双执行环境：桌面端操作本地应用，云端操作浏览器。"**

→ **分工律**：**本地做"只能在本机做的事"（本地 App、本地数据、系统 GUI、设备连接器）；云端做"必须在受控环境做的事"（浏览器自动化、办公 SaaS CLI、转码与批量文件处理）。** 本地浏览器代操作页 `/browser` 与云端浏览器栈是同一能力的两个入口——一个在端上呈现、一个在云上执行（见 3.4）。

## 3.3 关系二：云端反向依赖本地设备在线（云端不是纯自足）

〔事实〕L3 §5.9 三条原文构成完整证据链：
1. `accessedThroughKeepOnlineStayConnected` = **"%s 通过 %s 访问，请保持该设备在线。"**
2. `allDevicesOffline` = **"所有设备都已离线"**（错误态）
3. `availableNowButNotAlways` = **"当前可用，但无法保证一直可用"**

〔事实〕另有 5 条 OS 绑定文案（"仅适用于 Windows/macOS/iPhone/安卓/Linux %s，请在 XX 上安装 Today 后使用"）〔L3 §5.9〕。
〔事实〕L3 §5.11 `capabilitiesDevicesSubtitle` = **"云电脑、手机和其他设备"** → **云电脑在设置里与手机并列为"设备"**。

〔推断（显式标注）〕**结论：这套架构不是"云端包打一切"，而是"云端编排 + 本地供给"。** 一部分能力（连接器）物理上跑在用户设备上，云端通过设备通道访问；设备全部离线时，这部分能力直接不可用。这解释了为什么前端需要 `capabilitiesDevices`、`registry/devices` 设备注册表、`allDevicesOffline` 错误文案——**"设备在线"是被产品显式建模的状态**。

## 3.4 关系三：本地是监督端与接管端（人在环的位置在本地）

〔事实〕L3 §5.7 browserUse 的接管语义完整表：

| key | 原文 | 关系含义 |
| --- | --- | --- |
| `takeControl` | **接管浏览器** | 本地 UI 接管云端浏览器 |
| `requestTakeover` · `controlling` · `cancelControl` · `finishControl` | 请求接管操作 · **浏览器由你接管中** · 取消接管 · 完成接管 | 接管是四态生命周期 |
| `takeControlHint` | 点击"接管"即可与浏览器互动 | 入口说明 |
| **`occupied`** | **浏览器正在由其他设备接管** | **同一云端会话可被多设备争抢** |
| **`liveScreen`** | **浏览器实时画面** | 云端浏览器画面串流到本地 |
| `waiting` | **等待模型指令** | 云端执行体的空闲态在本地可见 |
| `switchToPan` · `switchToPointer` | 切换到手指模式 · 切换到鼠标模式 | 移动端接管适配 |
| **`stopMessage`** | **"你的 agent 会停在原地，其他不会有任何更改。"** | 停止的语义承诺（不产生副作用） |
| `statusUncertain` / `statusUnconfirmed` / `actionUnconfirmed` / `tabCloseUnconfirmed` / `actionIncomplete` | 任务状态待确认 / 暂时无法确认任务状态，请稍后重试。/ 浏览器未确认此次操作，请检查当前状态后再试。/ 未能确认标签页已关闭，请重试 / 操作未完成，请重新连接后重试。 | **云端执行的结果是"可能不确定"的**，需用户复核 |
| `needsUserAction` | 需要你完成 | 人机交接点 |
| `pasteFailed` | 粘贴失败，请检查连接并将文字控制在 4,096 字符以内。 | 通道有 4,096 字符上限 |

〔事实 + 推断〕**关系定性：云端是执行主体，本地是人机接口（画面串流 + 接管 + 状态确认）。** "浏览器正在由其他设备接管"证明**一个云端浏览器会话可以跨设备共享/争抢**；一整套 `*Unconfirmed` 文案证明**云端动作的回执不可靠，产品选择把不确定性显式暴露给本地用户**，而不是假装成功。

## 3.5 关系四：授权路径穿过前端（云端 CLI 需要本地页面授权）

〔事实〕L3 §3.3 目录树有 **`features/dingtalk-cli-permission/page`**（钉钉 CLI 权限页）；L3 §7.2 API 分组 public 里第 2 条是 **`dingtalk`**（APK 下载、**钉钉申请**、iOS 内测、候补名单）；L6 §04 有 **`dws` = 钉钉（DingTalk Workspace）real 61,365,768 B**。
〔推断（显式标注）〕**能力链是：前端专门做一个"钉钉 CLI 权限"页 → 用户在前端授权 → 云端 `dws` CLI 才能用企业数据。** 即**云端的办公 CLI 不是匿名可用，授权动作发生在前端（本地），执行发生在云端**。（两者是同一能力的三处落点，文档未明写因果，故标推断；但"dingtalk-cli-permission"这个页面名 + "dingtalk" 这个 API + "dws" 这个 CLI 三者同指钉钉，指向性很强。）

## 3.6 关系五：执行痕迹与事件流对上（控制面 ↔ 执行面）

〔事实〕L6 §8.2：`/tmp/task-agent-runs/<uuid>/work/` ↔ L5 事件 `task.run.tool_started` / `tool_completed` / `agent_turn_completed` / `completed` / `failed`，**"L5（接口契约）和 L6（物理落点）第一次完全对上"**。
〔事实〕L3 侧对应文案：`taskStarted`/`taskCompleted`/`taskFailed`/`taskStopped` = 任务已开始/已完成/失败/已停止：%s；`reactionUsingBrowser` = 正在使用浏览器；`fromTask` = 来自任务：%s〔L3 §5.6〕；`/ongoing` 页与 `/tasks/[id]` 页〔L3 §2.1〕。
→ **链路**：云端沙箱开 `work/` 执行 → 产生 `task.run.*` 事件 → 控制面 → 前端任务/进行中页与对话流（"来自任务：%s"）。

## 3.7 关系六：状态与持久化的三层边界

| 层 | 存什么 | 存活期 | 证据 |
| --- | --- | --- | --- |
| **任务沙箱** `/tmp/task-agent-runs/<uuid>/work/` | 本次任务的工作文件 | **用完即清**（空目录为证） | L6 §8.2、§01 |
| **云端持久根** `/var/lib/sandbox/durable/` | 未知（5 个子项未展开） | 可能跨会话 | L6 §2.3 |
| **本地 Recipe / 会话** | 运行配方 | **只存在会话内存，退出即清空** | L6 §2.3 互引 L4；L3 §5.8 互引 L2 `native-account-session` |
| **服务端长期记忆** | 跨会话记忆 | **Pro 才有（付费墙）** | L3 §5.8 `onboardingProBenefit2` = "完整的长期记忆" |

〔事实 + 推断〕**"长期"落在服务端，不在本地、也不在任务沙箱。** 云端沙箱的 `durable/` 是唯一可能的"云端自身持久化"，但未展开，**不能下结论**（L6 §11 建议②正是指向它）。
〔未证实推断〕L3 `nextReflectTonightAround3Am` = "下次反思：今晚约 3 点。" 的**夜间反思**最可能跑在云端（常驻、按计划、需要算力），但**两文档均未说明执行位置**——标为待核。

## 3.8 一条端到端链路（据以上证据拼装，标注推断）

```
① 用户在前端/微信发起（/chat、channels `whereReachFirst` 主动消息也会推到这里）
② 控制面立项 → 云端沙箱开 /tmp/task-agent-runs/<uuid>/work/
③ today-daemon / envd 拉起能力：
   ├─ 需要 SaaS 操作 → /opt/managed-cli/<cli>（11 个，wrapper→real）
   ├─ 需要网页操作 → Xvfb + Chromium + agent-browser(+stealth)
   ├─ 需要转码/文档 → ffmpeg / sox / poppler / imagemagick
   └─ 需要某设备上的连接器 → 经设备通道回本地（`请保持该设备在线`）
④ 执行事件 task.run.* 上抛；结果转 → TCK 卡片（.tckb：widget.mjs/css + integrity）
⑤ 本地呈现：今日页 3 版 / 任务页 / 对话流（"来自任务：%s"）；卡片可 not-interested / adjust
⑥ 需人工时：本地接管云端浏览器（liveScreen + takeControl；`occupied` 处理跨设备争抢）
⑦ 结束：work/ 清理；记忆经"反思"归于服务端（Pro 长期记忆）
```

---

# 第四部分：一致性核对与矛盾清单

> 分三类：**〔算术核对〕我复算通过**（文档可信）、**〔矛盾〕文档内部不一致**（须标注，取哪个为准）、**〔缺口〕材料本身没有**（不可推断）。

## 4.1 复算通过（增强可信度）

| # | 项 | 复核 | 结论 |
| --- | --- | --- | --- |
| V1 | L3 路由分组 19 行求和 | 30+13+9+9+7+7+7+7+5+5+4+4+4+3+2+2+2+3+5 = **128** | ✅ 通过 |
| V2 | L3 页面数 | 30+9+9+7+7+7+7+5+3+3 = **87** | ✅ 通过 |
| V3 | L3 API 数 | 13+5+4+4+4+2+2+5 = **39**；§7.2 分组 13+5+4+4+4+2+2+2+3 = **39** | ✅ 两处一致 |
| V4 | L3 总数 | 87+39+2 = **128** | ✅ 通过（但 §02 末句写错，见 C1） |
| V5 | L3 i18n 19 行求和 | **1740** | ✅ 通过 |
| V6 | L3 "24 域" | 17 单域 + 2 + 5 = **24** | ✅ 通过 |
| V7 | L6 microsandbox "6 组件" | 2+1+1+1+1 = **6**，与 §2.1 前 6 行对应 | ✅ 通过 |
| V8 | L6 managed-cli c=21 | 10 对（20）+ m365 目录（1）= **21** → **11 个 CLI** | ✅ 与"11"自洽，反证 §04 表缺 1 个（见 C4） |

## 4.2 文档内部矛盾（须标注）

| # | 位置 | 矛盾 | 判定/采用 |
| --- | --- | --- | --- |
| **C1** | L3 §02 末句 | "合计：87 条页面路由 + 39 条 API 路由 = 128"（实为 126） | **算术笔误**。按同节绿框"87+39+2"与 V1–V4 求和，**正确式 = 87 页面 + 39 API + 2 `.well-known` = 128** |
| **C2** | L3 header/meta vs §04/§3.2/§10 | header 标 "i18n 1740×3 语"、§10 写"1740 × 3 语言全部提取"、footer 产物只 `i18n_{zh,en,ja}.json`；但 §04 绿框写"**4 种语言版本（en / zh / zh-Hant / ja）**"、§3.2 写 `@todayai-labs/i18n` 基础文案 **4 语言** | **口径差**：**产品含 4 语言，本轮实际提取 3 语言（zh/en/ja）**；zh-Hant 来自基础包未见导出。以"4 语言存在、3 语言提取"表述，不夸大为"4 语言全提取" |
| **C3** | L3 §2.1 vs §4.1 | §2.1 给 `/memories/phone-calls` 标 i18n 域 `phone-calls`，但 §4.1 的"24 域"表**不含 `phone-calls`** | **§4.1 域表不完整**：至少还有第 25 个域 `phone-calls` 未列（条数未知）。不影响 1740 求和（求和覆盖的是"已列域"） |
| **C4** | L6 标题/§00/§03/§04/§10 vs §04 表 | 通篇"**11 个办公 CLI**"、`/opt/managed-cli/` c=**21**，但 §04 表与 §4.2 wrapper 表各只有 **10 行** | **"11"为真、枚举缺 1**。V8 算术证明：19（文档表可解释的条目）+ 2（一对 wrapper+real）= 21。**缺的第 11 个 CLI 名称本层材料未出现 → 待核，不得猜** |
| **C5** | L3 header vs §10 | header "9 个内部包"，§10 "内部包 9 + 2 = 11 个全部识别" | 非矛盾，**口径不同**（9 内部 + 2 `@todayai-labs` = 11） |
| **C6** | L6 §09.2 vs §11 | §11 写"B 级 4"，但 §09.2 表中 B 级仅 3 行（E2B 风格 / pnpm 路径改写 / 两个 34 是副本） | **计数差 1**，B 级第 4 项未在表中单列 → 以 §09.2 表为准（3 项），§11 的"4"待核 |
| **C7** | L3 §01 | "63,950,872 B" 标注为 "60.99 MB"；实际 63,950,872 B = **60.99 MiB = 63.95 MB（十进制）** | **单位混用**（MB/MiB），数值本身无误 |
| **C8** | L3 §5.4 | key 名 `eachFileMustUnder100mb`（100MB）vs 原文值"每个文件必须小于 **50MB**" | **key 名历史遗留**，**以原文值 50MB 为准** |

## 4.3 缺口（材料本身没有，不可推断）

| # | 缺口 | 出处 | 影响 |
| --- | --- | --- | --- |
| G1 | L3 只逐页列了 87 页中的 30 页（opal），其余 57 页只有组级一句话 | L3 §02 vs §2.1 | "87 页逐页文案结构"做不到，只能到"9 页面族 + 24 域" |
| G2 | L3 health 283 条（最大域）未全文 dump，只有 key 结构与少量样本 | L3 §09 D 级 | 健康域的界面文案是最大空白 |
| G3 | L3 `@todayai-labs/tck-bundle-format` 包存在，规范内容未提取 | L3 §09 D 级 | `.tckb` 的字段级规范（format.json/manifest.json 结构）未知 |
| G4 | L6 目录树无"内容"字段：技能名、manifest、daemon 逻辑、durable 5 项、wrapper 内容全部不可知 | L6 §09 | 云端的"判断逻辑"整体不可知 |
| G5 | L6 11 个 CLI 的能力只到"平台对象"级，无命令清单 | L6 §04 | "逐 CLI 能力"只能给到平台级；M365 有 1.16MB 命令定义但未提取 |
| G6 | L3 §2.1 中 `/ongoing`、`/ongoing/[id]`、`/calendar` 三页标"无 i18n 域" | L3 §2.1 | 三页文案来源未交代（可能硬编码） |

---

# 第五部分：对原型的可执行含义（推论，非文档事实）

> 显式标注为**推论**，供 H5 原型推进参考，不进入事实口径。

1. **页面骨架可直接对齐 30 页 opal 清单**（§1.4），导航分区用 9 个页面族（§1.3）——这是文档唯一逐页确认过的部分。
2. **文案可直接用 1740 条中的 13 个域原文**（§1.6）：欢迎/引导三价值主张、三条硬约束、六类数据源、记忆（含"下次反思：今晚约 3 点"）、亲密度、chat 双维反馈、浏览器接管全状态、三档套餐、连接器设备在线、微信接入、能力设置、任务/定时/技能。
3. **浏览器代操作页**是最能体现"云端执行 ↔ 本地接管"关系的界面，`browserUse` 全 64 条给了完整状态机（接管四态 + 5 种"未确认" + 跨设备占用 + 实时画面 + 手掌/指针模式 + 4096 字符粘贴上限）〔§1.6.6/§3.4〕。
4. **设置页"设备"分组**必须出现"云电脑"，且要能表达"设备离线 → 能力不可用"（`allDevicesOffline`、`请保持该设备在线`）。
5. **任务卡应显式呈现不确定性**：云端动作有 `statusUncertain`/`actionUnconfirmed` 等 5 种回执，不要默认"成功"。
6. **克制机制**照 §6.3 做"逐条开关 + 不感兴趣 + 调整"三层，但要注意文档自己指出的缺陷："**先推再让你关**"。

---

# 第六部分：证据索引（文档章节 ↔ 本报告小节）

| 文档 | 章节 | 内容 | 本报告 |
| --- | --- | --- | --- |
| L3 | header / §01 / §1.1 / §1.2 | 打包基线、空壳 source map、chunk 名反解 | 1.1 |
| L3 | §02 / §2.1 | 128 路由 19 分组、87/39/2、30 核心页 | 1.2 / 1.3 / 1.4 |
| L3 | §03 / §3.1 / §3.2 / §3.3 | 目录结构、9+2 包、129 模块 | 1.8.1 / 1.8.2 |
| L3 | §04 / §4.1 | 1740 条 / 24 域 | 1.5 |
| L3 | §05.1–§05.12 | 13 域原文 | 1.6 |
| L3 | §06.1–§06.3 | TCK 包格式、并行路由、13 API | 1.7 |
| L3 | §07.1–§07.3 | 数据层、39 API、WS 通道 | 1.8.3 |
| L3 | §08 / §09 / §10 | M1–M4、D 级、82% | 1.9 |
| L6 | §00 / §01 / §1.1 | 任务书、环境基线、根目录 24 条目 | 2.1 |
| L6 | §02.1–§02.4 | microsandbox 组件、6 wrapper、状态根、envd | 2.2 |
| L6 | §03 | /opt 九子项、mitm 区分 | 2.3 |
| L6 | §04 / §4.1 / §4.2 | 11 CLI、M365 特例、wrapper 尺寸 | 2.4 |
| L6 | §05–§05.2 | 34+34 技能、探针 | 2.5 |
| L6 | §06 | 双浏览器栈 | 2.6 |
| L6 | §07.1–§07.4 | 多媒体/文档链、585 包、6 意外包 | 2.7 |
| L6 | §08.1–§08.2 | today-daemon、task-agent-runs | 2.8 |
| L6 | §09 / §9.1 / §9.2 | 四字段、不可知、可确认 | 2.9 |
| L6 | §10 / §11 | M1–M4、55%、两条建议 | 2.10 |
| L3+L6 | 交叉 | 双执行环境、设备在线、接管、任务痕迹、持久化 | 第三部分 |

---

**报告结束。** 事实均可在标注章节原文复现；〔矛盾〕〔缺口〕〔推断〕已逐处显式标注，未做任何无出处补写。
