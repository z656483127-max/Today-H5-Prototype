# Today 原版机制取证 · 剩余批次（03–16）逐字通读报告

> 报告代号：**forensic-rest**
> 生成时间：2026-12-05（本机时钟）
> 阅读方式：逐字全读，非摘要、非抽样。每份文件从 L1 读到末行（含中间空行与分割线）。
> 引用约定：`〔03:L233〕` = 文件 `03_功能完整性审计_官方与安装包交叉核对.md` 第 233 行。行号以 `read` 工具返回的原始行号为准。
> 用途：把「取证材料里写了什么」与「我们据此能断言什么」切开，供后续 H5 / SPEC / 机制推导回填时引用。

---

## 0. 阅读范围与完整性声明（先讲清楚，再讲结论）

### 0.1 委托称 13 份，清单实列 12 个路径

委托文字说「13 份」，但正文只列了 **12 条路径**（03/04/05/06/07/08/09/10/11/12/13/16）。

- 已逐字读完 **所列 12 份**，无跳过、无省略。
- **第 13 份未指明**。同目录下另有 00/01/02/14/15/17/18/19/20/21 等兄弟文件，均不在本次清单内，未纳入本报告。
- 如需补齐第 13 份，请指定路径；本报告不猜测对象。

### 0.2 完整性对账（可复核）

| # | 文件 | 行数 | 字节 |
|:-:|---|--:|--:|
| 03 | 03_功能完整性审计_官方与安装包交叉核对.md | 344 | 25,509 |
| 04 | 04_外部情报补充_GitHub逆向与官方基准.md | 223 | 9,513 |
| 05 | 05_Omni-Life论文全文精读台账.md | 306 | 13,270 |
| 06 | 06_RealtimeVenus精读与功能清单总表.md | 265 | 11,523 |
| 07 | 07_外部渠道扩充与一致性修复台账.md | 232 | 8,455 |
| 08 | 08_官方博客与集成清单_第二轮取证.md | 242 | 8,859 |
| 09 | 09_十二专题深度分析_第三轮取证.md | 174 | 6,606 |
| 10 | 10_官方原文与晚点专访_第四轮取证.md | 291 | 12,883 |
| 11 | 11_GitHub逆向工程实证_第五轮取证.md | 317 | 9,831 |
| 12 | 12_APK逆向与设备连接器实测_第六轮取证.md | 353 | 11,443 |
| 13 | 13_实测边界值_第七轮取证.md | 262 | 8,506 |
| 16 | 16_Today剩余7专题精读台账_20261130.md | 221 | 9,527 |
| **合计** | | **3,230** | **135,925** |

### 0.3 证据等级（沿用材料自评，不另行拔高）

| 级 | 定义 | 本批材料中的代表 |
|:-:|---|---|
| **A** | 官方原文 / 可运行代码 / 真实请求响应 / 实测带日期 | 03 的 asar 统计、04 的 GitHub 协议、05 论文全文、11 的端点与加密、12 的 APK + 设备连接器实测、13 的边界值、08/10 的官网页 |
| **B** | 从 A 级事实**反推**的命名与分类（命名清楚，但生成逻辑不可见） | 03 的「19 个内容域」、07 的「Capabilities 六大能力」归类 |
| **C** | 媒体 / 第三方评测 / 二手 | 07 的融资报道、09 的极客公园实测、04 的 Muse 对标 |
| **D** | 材料内部的推测，材料自己已标注为推测 | 03 的「打电话前端入口」、07 的「云电脑配额」 |

> 材料本身有很强的自我审计习惯：每份都写「本轮我犯的错」「诚实边界」「未覆盖项」。本报告保留这些自述，并把它们当作**可信度元数据**而不是噪音。

---

# 第一部分 · 逐份关键事实卡

---

## 1. 03 — 功能完整性审计：官方 × 安装包 × 枚举 × 工具 四路交叉

### 1.1 一句话结论（原文）

> **「不全。39 项对照下来，确证 20 项缺失或严重不完整。」**〔03:L5〕

补充原话：**「功能蒸馏做到了『官方 7 大块 + 主要业务页』这一级，做到了 80%；但做到『工具 × 卡片 × 枚举』这一级，只做到 30%。地基还需要补。」**〔03:L344〕

### 1.2 四路证据源（谁有权威）

| # | 证据源 | 性质 | 规模 |
|:-:|---|---|---|
| ① | Google Play 官方页 `ai.today.android.app`，更新 2026-10-15，开发者 TODAY AI PTE. LTD.（新加坡） | 官方对外功能声明 | 7 大功能块 |
| ② | 安装包 `prod.asar` **v1.27.1** | 硬证据 | **81 页 / 37 卡 / 27 工具 / 44 实时事件** |
| ③ | **242 组枚举**（all_enums.tsv） | 状态机 = 功能存在证明 | 242 组 |
| ④ | **27 个 Agent 工具**（tools_full.txt） | Agent 能力边界 | 27 个，参数级 |

〔03:L13-16〕
判据原文：**「四路都指向同一个功能，才算确证存在。」**〔03:L18〕

### 1.3 官方 7 大功能块（原文关键句）

| # | 官方原题 | 原文关键句 |
|:-:|---|---|
| 1 | CHAT NATURALLY | text or voice, share images and files, quick question → complex request |
| 2 | BUILD USEFUL MEMORY | memory remembers important context from your conversations，少重复、越用越准 |
| 3 | TURN REQUESTS INTO ACTION | research / organize / multi-step；**Longer tasks can continue in the background, and scheduled tasks can run when you need them** |
| 4 | STAY AHEAD OF YOUR DAY | **personalized daily briefings**, timely updates, **proactive follow-ups** |
| 5 | CONNECT THE SERVICES YOU USE | **email, calendars, documents** |
| 6 | CONTINUE ACROSS CHANNELS | **through supported messaging channels**，and **receive notifications** |
| 7 | YOU'RE IN CONTROL | Device features and external services are **only used with your permission**，可随时管理 |

〔03:L28-34〕

> 审计自己的评语：**「官方只给 7 块。但安装包里挖出来的是 81 页 + 37 卡 + 27 工具。」**〔03:L36〕

### 1.4 81 页（17 组）

| 组 | 页数 | 代表 |
|---|--:|---|
| A_Today | 6 | `/` `/today` `/today/v1` `/today-v3` `/today-demo` `/today-demo/scene` |
| B_Chat | 1 | `/chat` |
| C_Memories | 6 | memories / [...id] / audio-notes(+[id]) / phone-calls(+[callId]) |
| D_Tasks | 6 | tasks(+[id], new) / routines(+[id]) / **tasks/routines/[id]** |
| E_Calendar / F_Health / G_Diaries | 1 / 4 / 2 | health: `/health` `/health/reports` `/health/signals` `/health/notes/[id]` |
| H_Ongoing / I_Profile | 2 / 5 | ongoing / profile, about, **rapport**, account, personal-info |
| J_Browser / **K_Feed** | 2 / 2 | `/feeds` `/feed/[[...batchId]]` |
| L_Connectors | 8 | connectors / legacy(connections, devices, devices/approve, denied, success) / app-permissions / connect/telegram / dingtalk/cli-access-request |
| M_Auth / N_Public / O_Legal / P_Internal / Q_Chrome | 14 / 10 / 2 / 2 / 4 | N_Public 含 **notifications-demo** |
| **Z_其他** | **4** | `_global-error` `_not-found` third-party-sharing **`waitlist`（此前完全没记）** |

〔03:L44-65〕

**⚠ 关键发现（原文加粗）**：
> **「81 页里没有 `/skills`、没有 `/channels`、没有 `/devices`、没有 `/usage`、没有 `/plans`。但深链路由表里这五个全都有。」**〔03:L67-68〕
> 二选一解释：新版已删页但深链没清，或这些页嵌在 `settings-panel` 内部。〔03:L68〕

### 1.5 37 张卡 = 24 feed + 13 pinned = 功能的「内容形态目录」

**24 张 feed（每日动态生成）**〔03:L74-101〕：good-morning / good-night / greeting / briefing / **body-signals** / **calendar-conflict** / coming-up / connect-health / **habits** / **language-practice** / **market-event** / **markets** / metric-board / **people-reminder** / pr-digest / review-queue / **spending** / subscriptions / **trip** / **weather-window** / apple-week-news / daily-moment / workout-plan / nutrition

**13 张 pinned-feed（长期看板）**〔03:L103-119〕：course-schedule / learning-path / meeting-schedule / todo-list / workout-plan / nutrition / health-vitals / f1-grand-prix / flight-price-drop / hbm-invest-news / apple-week-news / wwdc-market / daily-moment

**反推出的 19 个功能域（官方 7 块一个都没写）**〔03:L121-130〕：
```
健康监测 · 日程冲突检测 · 习惯追踪 · 学习进度 · 行情监控
持仓风险 · 数据看板 · 关系维护(生日/久未联系) · 研发协作(PR/review)
财务预算 · 订阅管理 · 价格监控(机票/商品) · 天气出行
课程管理 · 待办 · 运动计划 · 营养追踪 · 赛事追踪 · 投资研究
```
> 材料自己标为 **B 级**：「命名清楚但服务端生成逻辑不可见」〔03:L337〕

### 1.6 27 个 Agent 工具 —— 覆盖度账单

**统计原文**：**「27 个工具里，我们清单完整覆盖的只有 2 个（BrowserUse），部分覆盖 5 个，缺 20 个。」**〔03:L166〕

工具全表（含「我们有没有」判定）〔03:L134-164〕，高价值项摘录：

| # | 工具 | 干什么 | 判定 |
|:-:|---|---|:-:|
| 1 | `Agent` | 创建持久化异步任务（generic/research） | ⚠️只说「任务」，没说异步 |
| 2 | `AgentList` | 查任务及状态 | ❌ |
| 3 | `AskUserQuestion` | 弹选择/时间卡（1-3 问） | ⚠️ |
| 5/7/8 | `ConnectorCredentialSave` / **`ConnectorSetup`** / `ConnectorStatus` | **接入未收录的远程 MCP** | ❌（用户可自己加 MCP） |
| 9/10 | **`DeviceInvoke` / `DeviceList`** | 读设备本地能力 / 列已连接设备 | ❌ |
| 11/13 | **`FileSend` / `ImageView`** | 对话内发文件 / 看图片内容 | ❌ |
| 12/15 | `GenerateAvatarDraft` / `ManageAvatarGeneration` | 头像候选与 list/select/regenerate | ❌ |
| 14 | `ManageAutomation` | 建/改/取消/暂停/恢复/查询**六种操作** | ⚠️ |
| 16 | `Mcp` | 调已连服务能力（list/search/describe/call） | ❌ |
| 17 | **`Memory`** | **7 命令** view/create/str_replace/insert/delete/rename/**history** | ⚠️**严重不完整——它有版本历史和精确编辑** |
| 18/19 | `SendMessageToAgent` / `StopAgent` | 追加输入 / 强制停止 | ❌ |
| 20 | **`TodayCopy`** | 草稿→可交付文件（sandbox/storage/device） | ❌ |
| 22/23 | **`WebFetch` / `WebSearch`** | 抓网页转文本 / 搜索（freshness day/week/month/year） | ❌ |
| 24-27 | **`time_calendar`(21参数) / `time_holiday`(CN/TW/HK/US, nyse/hkex/sse) / `time_lunar` / `time_zone`** | 时间计算四件套 | ❌ |

### 1.7 深链路由表暴露的隐藏功能

| host | 目标 | 页面树里有吗 |
|---|---|:-:|
| **skills** | `/skills` · `/skills/{name}?source=` | ❌ |
| **channels** | `/channels` | ❌ |
| connectors | `/connectors[/{id}?credentials=true]` · `?action=custom-mcp` | ✅（含**自定义 MCP 入口**） |
| **devices** | `/devices` | ❌ |
| **plan** | `/settings/plans` | ❌ |
| contact_support | `/settings/contact` | ❌ |
| home | 按 tab 分发 chat/today/memories/tasks/**devices**/profile | — |
| ideas / **public-share-links** / **invitations** / **usage** / support | 只返回 action 不返回路由 | ❌ |

〔03:L170-192〕
> 结论：从深链反推出 **技能、通道、设备、邀请 + 用量 + 套餐** 六项。〔03:L192〕

### 1.8 242 组枚举里的「功能存在证明」（挑最硬的）

| 枚举 | 证明什么 | 我们 |
|---|---|:-:|
| `queued\|dialing\|in_call\|ended\|dial_failed\|rejected\|cancelled\|unknown` | **能主动打出去（8 态），不只是记录** | ❌ 完全缺 |
| `thumbs_up\|heart\|celebrate\|got_it\|eyes\|wave\|computer` | 消息表情回应 7 种 | ❌ |
| `connector\|skill\|device\|automation\|component` | **5 种资产类型，skill 是独立资产** | ❌ |
| `me\|tasks\|devices\|diaries\|counters.skills\|counters.connectors\|counters.automations\|counters.channels` | Profile 汇总跨 8 域 | ❌ |
| `task_template.catalog_changed` / `automation_template.catalog_changed` | **任务/自动化模板目录** | ❌ 完全缺 |
| `avatar_candidates_card` | 独立卡类型 | ❌ |
| `inspiration_onboarding` | 第五种触发类型 | ❌ |
| 9 种引导（welcome / feature_intro / morning_brief / evening_brief / health_report / health_brief / first_health_report / weekly_health_report / diary） | 引导体系 | ❌ |
| 健康 15 域（sleep/recovery/activity/workout/cycle/vitals/strain/body/mobility/nutrition/mind/symptoms/medications/profile/clinical_records） | 只列了 4 页 UI | ⚠️ |
| `1x1\|2x1\|1x2\|2x2\|4x2\|4x4\|fill-auto` | 7 种卡片网格尺寸 | ❌ |
| 9 种卡片类型（text/attachment/qa×5/connector_auth_card/avatar_candidates_card） | 只提了 QA | ⚠️ |
| `registry\|task_agent_default\|fallback` | **模型路由三级兜底** | ❌ |
| `agent.read\|agent.write\|storage.local` | **记忆文件权限三档** | ❌ |
| `user_stopped\|goal_achieved\|agreed_expiry` + `pause\|resume\|end\|reopen` | Ongoing 结束三态 + 四动作 | ❌ |
| `pro_1x…ultra_6x\|internal_staff\|legacy_pro_monthly\|legacy_ultra_monthly` | **9 档额度** | ❌（只说三档） |
| 计费 14 态 + **22 个计费触达点** | 全生命周期 | ❌ |
| `week\|day\|12h\|6h\|3h\|hour` / `awake\|rem\|light\|deep` / `zone1-5` / `under_30m…90m_plus` / `1…6+` | 6 档时间窗 / 睡眠 4 期 / 心率 5 区 / 会话时长 4 档 / 频次分桶 | ❌ |

〔03:L196-226〕

### 1.9 覆盖度与缺失清单（数字层）

| 判定 | 项数 | 原文说明 |
|---|--:|---|
| ✅ 完整覆盖 | **16** | 列了 36 个条目名并写「约 36 项基本对得上」 |
| ⚠️ 不完整 | **3** | 记忆注入（缺 7 命令+版本历史）· 聊天（缺图片/文件/reactions）· 任务（缺模板/后台/停止） |
| ❌ 完全缺失 | **20+** | 见缺失清单 |

〔03:L233-237〕

> ⚠ **本材料内部不一致（本报告核对发现）**：同一格「项数」写 **16**，说明栏却列了 **36 个条目**并称「约 36 项基本对得上」〔03:L235〕。按 `16 + 3 + 20 = 39` 反算，采信 **16**；「36」应视为把判定列与说明列混淆。**回填时勿同时引用 16 与 36。**

**缺失清单 20 项（按严重度）**〔03:L243-262〕，前 10：

| # | 缺失 | 证据 | 严重度 |
|:-:|---|---|:-:|
| 1 | **打电话（能打出去）** | 枚举 8 态 queued→dialing→in_call→ended | 🔴 极高 |
| 2 | **技能系统 Skills** | `/skills`·`/skills/{name}`·`counter.skills`·5 资产类型·连接器三层结构 | 🔴 极高 |
| 3 | **任务模板/自动化模板目录** | `*_template.catalog_changed`·`type_not_found` | 🔴 极高 |
| 4 | **记忆 7 命令 + 版本历史** | `Memory` 工具 + `cursor` 分页 | 🔴 极高 |
| 5 | 设备管理（DeviceList/DeviceInvoke） | `/devices`·2 工具·`connection\|current_device\|platform_devices` | 🟠 高 |
| 6 | 通道管理（channels 独立页） | `/channels`·`counter.channels`·三种连接方式 `telegram_native_deeplink\|wechat_native_qr\|oauth_poll` | 🟠 高 |
| 7 | 表情回应 Reactions | 7 种 + `chat.message_reactions_updated.v1` | 🟠 高 |
| 8 | 文件发送/图片查看 | `FileSend`·`ImageView`（storage 文件 ID + 版本 ID） | 🟠 高 |
| 9 | 头像生成系统 | 2 工具 + `avatar_candidates_card` + `avatarStates` Record | 🟠 高 |
| 10 | 用户自定义 MCP 接入 | `ConnectorSetup`(endpoint + source: official/third_party) + `?action=custom-mcp` | 🟠 高 |

### 1.10 「前端展现 → 机制约束」对照（材料认为最重要的一节）

材料原话：**「这是用户强调的重点——展现方式决定机制判断逻辑。」**〔03:L268〕

精选 10 条（全表 26 条在〔03:L270-296〕）：

| 功能 | 前端展现 | 反推的机制约束 |
|---|---|---|
| 今日页 | 14 张卡垂直流，4 tab（全部/重要/已读/已隐藏） | **必须分「重要」和「已读」两维**——重要度独立字段，已读独立状态 |
| 批次视图 | 点进一批看全部卡 | 必须按批打包（bundle + 内容寻址） |
| 卡片动作 | 底部 1-2 按钮（"Review this fare"） | **动作只能填输入框，不能直接执行**——实质操作回对话 |
| 通话记录 | 卡片 + **情绪轨迹柱状图（18 根柱）** | 必须逐段分析情绪并留数组 |
| 记忆列表 | 5 tab + 双方向（关于你/关于 Spark） | 记忆必须分「对象」维度 |
| **关于我** | 4 分块（基本/工作/健康/关系）+「可逐条纠正」 | **记忆必须可定位到条目并可改** |
| 任务详情 | 5 步骤圆点（✓✓●○○）+ **实时日志滚动** | 必须逐步记录 + 有日志流 |
| Ongoing | 进度条 + 「预计还需 15 分钟」+ 脉冲圆点 | **必须有 ETA 估算** |
| 健康总览 | 6 指标方格（值 + 变化量 -33pt） | 每指标必须有「当前值 + 相对基线差」 |
| 健康信号 | 4 条，每带彩色圆点（红/黄/绿）+ 原因行 | 信号必须分风险等级 + 带归因 |
| QA 卡片 | 1-3 问，2-10 选项，**永远有「其他」** | 必须允自定义输入 |
| Onboarding | 单步单问 8-11 步，末步选套餐 | 必须能中断续做（`init\|completed\|expired`） |

### 1.11 诚实边界（材料自列）

| 项 | 状态 |
|---|---|
| 81 页 / 37 卡 / 27 工具 / 242 枚举 / 44 事件 | ✅ 安装包硬证据 |
| 19 个内容域 | ⚠️ 从卡片 summary 反推，**B 级** |
| skills 页是否存在 | ⚠️ **深链有、page_tree 无** |
| **打电话功能入口** | ⚠️ **枚举证明状态机存在，但没定位到拨号 UI**（phone-calls 页只有记录） |
| **53 vs 27 工具数** | ⚠️ **manifest 报 toolCount=53，tools_full.txt 只有 27 → 另有 26 个未提取** |

〔03:L335-340〕

### 1.12 三个最严重的缺口（材料自评）

1. **打电话** —— 8 态状态机明写 `dialing → in_call`，我们只做了记录页。
2. **技能 Skills** —— 连接器 → **技能** → 卡片三层，**中间这一层整层没有**。
3. **模板 Templates** —— 有目录、有版本、有变更通知，**完整子系统，零记录**。

〔03:L313-317〕

---

## 2. 04 — 外部情报补充：GitHub 逆向 + 官方基准

### 2.1 仓库盘点

| 仓库 | 状态 | 内容 |
|---|:-:|---|
| `jzPPP3333/cpa-today-plugin` | **在线**（MIT v0.1.2） | Go 插件，52 文件，把 Today 私有协议译成 OpenAI/Anthropic 兼容；含 `testtools/mock_today.py` + 完整测试 |
| `shuaichao171/TodayProxy` | **404 已删** | Node 反代网关，曾带 `REVERSE-ENGINEERING.md` |
| `todayai-labs`（官方） | 在线 | 仅 2 仓库：`PermissionsKit`(fork) + **`omni-life`（自有，139MB，Python）** |
| `satory074/todayai` | 在线 | **与本产品无关**（同名 Astro 信息聚合器，勿混淆） |

〔04:L13-16〕
**逆向目标版本**：Today CN Desktop **1.22.7**（Electron 43 + 内嵌 Next.js）〔04:L18〕

### 2.2 三域名 · 双区域

| 区域 | App | API | Auth |
|---|---|---|---|
| 国际 | `today.ai` | `api.today.ai` | `auth.today.ai` |
| 中国 | `todayai.cn` | `api.todayai.cn` | `auth.todayai.cn` |

中国版产品名：**小芽**〔04:L26-31〕

### 2.3 鉴权四步（A 级）

```
① 登录 → __Secure-better-auth.session_token（Better Auth，形如 xxx.yyy=）
② POST {app}/api/token  {audience:"{api}", expiresIn:3600} + Cookie/Origin/Referer → {token, expiresIn}
③ Authorization: Bearer <JWT> → {api}/v1/*
④ 401 → 作废 JWT → 重换一次 → 重试（只一次）
```
- **两层认证，不是一层**
- **JWT 提前 60 秒续期**（不等过期）

〔04:L36-44〕

### 2.4 对话协议 —— 发送 + 轮询

```
POST {api}/v1/messages
{ content, messageType:"text", clientMessageId:"msg_<24hex>", channel:"main", threadId? }
→ 202 {threadId, messageId}

GET {api}/v1/conversations/messages?isMainChat=true&limit=N
→ data.items[] : { threadId, role, state, isFinal, body:{ parts:[{messageType, content:{text}}] } }
取：threadId 匹配 + role=assistant + state=completed（或 isFinal）
正文：body.parts[] 里 messageType=text 的 content.text 拼接
```
〔04:L49-58〕

**三个字段陷阱（缺一不可）**〔04:L60-64〕：
1. `channel:"main"` 必填——缺了消息不进主对话，`?isMainChat=true` 永远查不到该 thread
2. `clientMessageId` 客户端生成（`msg_<24hex>`），是幂等键
3. 必须按 `threadId` 过滤——返回的是「所有会话最近 N 条」

**轮询实测值**〔04:L66-74〕：

| 参数 | 值 |
|---|---|
| 起始间隔 | **200ms**（非 1s——上游单次请求本身 1.5–2.7s） |
| 递增步长 | +100ms，最多到 1s |
| 超时 | **240s** |
| 每次取 | `limit=3` |

**伪流式**：比对两次轮询文本，新文本以旧文本为前缀且更长 → 吐新增部分作为 delta。〔04:L74〕

### 2.5 六个端点 + 三个模型

| 方法 | 路径 | 干什么 |
|---|---|---|
| POST | `{app}/api/token` | Cookie → JWT |
| GET | `{api}/v1/users/me` | 用户信息 |
| GET | `{api}/v1/pricing/status` | **套餐 + 用量 + 模型选项（三者同源）** |
| PUT | `{api}/v1/pricing/model-option` | 切换模型 `{optionId}` |
| POST | `{api}/v1/messages` | 发消息 |
| GET | `{api}/v1/conversations/messages` | 取消息 |

〔04:L76-86〕

| optionId | 模型 ID | 备注 |
|---|---|---|
| `model.deepseek-v4.1-flash` | deepseek-v4.1-flash | 默认 |
| `model.glm-5.3` | glm-5.3 | 智谱 |
| **`model.minimax-m31-flash`** | **minimax-m31-flash** | **★ 242 组枚举里没有，本次新发现** |

> **模型清单随套餐变化**，真实清单来自 `/v1/pricing/status` 的 `modelOptions`，命名约定 `model.<id>`。〔04:L95〕

### 2.6 三个明说的限制（这一段是理解全产品的钥匙）

| 限制 | 原文 | 含义 |
|---|---|---|
| 无真流式 | 「上游没有 SSE」「stream:true 只是分片下发一次性响应」 | 首字延迟取决于轮询命中 |
| 纯文本 | 「只接受一个文本字段，**没有 system role**」 | history 压成 `[历史对话]`+`[当前消息]` |
| 无工具调用 | 「上游没有 function calling 入口」 | 反代层拿不到工具（**App 内部可能有**） |

〔04:L108-114〕
**上下文长度未知**（「可能 128k」）。反代层 `context_turns: 0` = 只带前一轮（保守设定，**不代表 App 本体**）。〔04:L116〕

> **★ 这一条解开了「记忆怎么注入」**：`/v1/messages` 只接受一个 `content` 文本字段，所以 **记忆 + 历史 + 用户输入全部由服务端拼成一个大文本**塞进去。客户端看不到拼接过程——这正是 A3 说「prompt 组装算法在服务端」的具体表现。〔04:L120〕

### 2.7 Omni-Life（官方基准，A 级）

- 仓库 `github.com/todayai-labs/omni-life`（官方组织，非 fork）
- **论文 arXiv 2611.02835**
- 数据集 HuggingFace `mengze-hong/omni-life`，最新 **r3.4.1（20261127）**
- 项目页 `todayai-labs.github.io/omni-life/`

〔04:L127-131〕

**核心命题（README 原文）**：
> *"Omni-Life tests whether real-time omnimodal assistants can **provide useful help at the right moment and stay silent when help is unnecessary**."*〔04:L135〕

> 「**这就是整个 Today AI 的产品哲学**：该说时说，不该说时沉默。9 态投递里 5 种「不推」、`deferred_dnd/suppressed/quarantined` 三种「不发」、质量标签 `over_selected`——**根源全在这句**。」〔04:L137-138〕

**README 版规模**〔04:L142-149〕：5 场景 / 12 服务组 · 400 视频（277 合成 + 123 真实）· 必需干预 **500**（297 assist 片段）· **只应沉默 103（26%）** · QA 800（400 内容 + 400 时机）· 11 个评测模型
（⚠ 论文版数字不同，见 §3：555 / 110 / 12）

**评分规则**〔04:L153-158〕：scene-level `Full Correct` 需同时满足 ①每个必需响应正确 ②都准时 ③**没有多余响应**。
> 「**『多嘴』是硬错，不是扣分项。**大多数评测测『答得对不对』，Omni-Life 测『该不该答』。」

**技术方向（目录反推）**〔04:L162-171〕：`stream-runtime` · `duplexomni` · **`realtime-venus-omni`** · `aura` / `gander` / `joyai-vl-interaction` · `venus_memory_v2.py` · `evaluation/ablation.py`
> 「**『venus』是内部实时交互系统代号**（venus-v2 / venus-memory-v2 / venus-omni）。记忆模块有独立版本号 → **记忆是单独演进的核心组件**。」〔04:L171〕

**它暴露的第二层缺失**〔04:L175-182〕：
| 层 | 内容 | 状态 |
|---|---|---|
| 第一层 | 81 页 + 37 卡 + 27 工具 | 已查出缺 20 项 |
| **第二层** | **实时全模态交互（视频流 + 音频流）** | **完全没覆盖** |
> 「81 页里看不到实时全模态，因为它**不是一个页面，是一个能力范式**。」

### 2.8 Muse 对标（C 级）

Meta Muse 2026-09-08 发布，首个登顶 App Store 的 personal AI agent。〔04:L188〕

| 维度 | Muse | Today |
|---|---|---|
| 入口 | FB/IG/WhatsApp 内嵌 | 独立端 + 微信/Telegram |
| 记忆 | Memory files 可读可编辑 | Markdown + SHA256 + runId |
| 目标 | Goals tab | Ongoing + 三层状态机 + ETA |
| 确认 | Approval cards | QA 卡片 1-3 问 + 永远有「其他」 |
| 审计 | activity log + 权限列表 | 四哈希 + 锚点校验 + 9 质量标签 |
| **支付** | **Link 钱包一次性卡号** | **未见等价物——Today 的缺口** |

〔04:L190-197〕
> 「两边长出同样四个零件：可编辑记忆、目标追踪、确认卡、活动审计。说明是该品类的结构性需求，不是某一家拍脑袋。」〔04:L199〕

### 2.9 还差什么（材料自列 6 项）

arXiv 全文 / 26 个缺失工具 / skills·channels·devices 页是否真存在 / 打电话入口 / 官方帮助中心 / Omni-Life 12 服务组具体名字。〔04:L216-222〕

---

## 3. 05 — Omni-Life 论文全文精读

### 3.1 元信息与规模

- **arXiv:2611.02835v1 [cs.CL] 02 Nov 2026**
- 标题：Omni-Life: Benchmarking Omnimodal Real-Time AI Assistants in People's Daily Lives
- 作者 12 人：Mengze Hong, Ziwei Shang, Di Liang, Zijian Li, Liang Zhu, Hongyu Shan, Robin Zhou, Minlong Peng, Zhiqiang Kou, Jia Wang, Di Jiang, Chen Jason Zhang
- 机构：**香港理工大学 · Today AI · 复旦大学 · 北京邮电大学**
- 读取规模：**2,616 行 / 111,176 字符**（原始 HTML 564,095 字节），L1–L2616 全覆盖

〔05:L12-17〕

### 3.2 与 README 版的关键差异（必须先对齐口径）

| 项 | README | 论文 | 采信 |
|---|---|---|---|
| 必需干预 | 500 | **555 个节点** | **论文** |
| 沉默片段 | 103 | **110 个视频** | **论文** |
| 评测模型 | 11 | **12 个配置** | **论文** |
| 术语精度 | "episodes" | "intervention nodes" 与 "videos" 是两个计数单位 | **论文** |

〔05:L23-28〕
> **这是「同一官方来源两个数字」的典型案例。任何报告引用 Omni-Life 规模时必须声明采信版本。**

### 3.3 五个行为标签（`f:(P,S,D) → A`）

| 标签 | 中文 | 定义 | 节点数 |
|---|---|---|--:|
| `[warn]` | 警告 | 提醒潜在风险；错误动作造成即时伤害时从 feedback 升级为 warn | **149** |
| `[inform]` | 告知 | 主动提供信息、报告状态或结果；计数/汇总归此类 | **362** |
| `[feedback]` | 反馈 | 评估或纠正用户动作（KR=inform / KP=feedback） | **29** |
| `[answer]` | 回答 | 回应用户直接提问；需证据支撑 | **15** |
| `[wait]` | 沉默 | **不应响应的情况，是显式行为不是缺失响应** | **685 区间** |

〔05:L36-42〕

**关键原则（L314）**：
> 「同一用户在不同情境需要不同行为；**用户特征提供背景，不直接决定预期行为**。」〔05:L44〕

### 3.4 四大支持类别（WHO ICF）与理论根基

1. **Perception 感知** —— 视觉/听觉/颜色等难获取的环境信息
2. **Cognition 认知** —— 状态变化觉察、情境理解、判断、注意、记忆
3. **Action 行动** —— 移动、动作执行、独立应对困难时的协助
4. **Communication 沟通** —— 多方交互中的表达与理解

〔05:L48-53〕

> **Gibson affordance**：「同一楼梯，对行走成年人是路径，对轮椅使用者是障碍。命题不是『发生了什么』，而是『**这个人需要什么支持**』。」〔05:L55〕

### 3.5 三维网格与场景/人群

```
scenario   —— 正在发生什么
population —— 谁的需求重要
device     —— 助手能观测到什么、视角静止还是移动
```
> 「构建时先过滤『人群×行为×视角×任务形式』不兼容组合，再展开成场景规格。**『特写可以识别物体，但无法建立视野外发生了什么。』**」〔05:L61-68〕

| 场景 | 视频数 |
|---|--:|
| Daily living & services 日常生活与服务 | 95（单干预 73/95） |
| Health & caregiving 健康与照护 | 70 |
| Travel & mobility 出行与移动 | 40 |
| Education & work 教育与工作 | 41 |
| Sports & leisure 运动与休闲 | 44 |
| **合计（干预视频）** | **290** |

〔05:L74-81〕

> ⚠ **本材料内部不一致（本报告核对发现）**：标题写「**12 人群/服务组**」，实际只列出 **11 个**：Infants and toddlers / Schoolchildren / Older adults / Visual impairment / Hearing impairment / Color-vision deficiency / Mobility impairment / Cognitive impairment / Chronic conditions / Multi-person settings / Pets〔05:L83〕。少的第 12 组需回论文 Table 1/11 复核。

### 3.6 数据集精确数字（Table 2）

| 指标 | 合成 | 真实 | 总计 |
|---|--:|--:|--:|
| 视频 | 277 | 123 | **400** |
| 需干预视频 | 184 | 106 | **290（72.5%）** |
| 应全程沉默 | 93 | 17 | **110（27.5%）** |
| 干预节点 | 255 | 300 | **555** |
| ├ Inform | 139 | 223 | 362 |
| ├ Warn | 92 | 57 | 149 |
| ├ Feedback | 11 | 18 | 29 |
| └ Answer | 13 | 2 | 15 |
| 沉默区间 | 370 | 315 | **685** |
| QA 题 | 554 | 246 | **800**（400 内容 + 400 时机） |

〔05:L87-100〕
（本报告已交叉验算：362+149+29+15=555 ✅；255+300=555 ✅；370+315=685 ✅；554+246=800 ✅；290/400=72.5% ✅；110/400=27.5% ✅）

### 3.7 555 节点的三功能分类（Table 7）

| 功能 | 节点数 | 定义 |
|---|--:|---|
| Preventive 预防 | **68** | 避免即将发生的错误或不良后果 |
| Corrective/remedial 纠正补救 | **157** | 处理已存在的偏差或有害状态 |
| Routine support 常规支持 | **330** | 提供被要求的信息、计数、回答、状态报告 |

〔05:L106-110〕
> 「**按目标问题分类不按行为标签**：提醒茶几=预防、跌落后指导=补救，两者都带 `[warn]`。**已有偏差优先**：阻止已摸插座的孩子=纠正性，尽管也预防电击。」〔05:L112-113〕

### 3.8 主结果（Table 4）——人类 53.10 vs 最强 4.48

| 模型 | Full Correct | Recall | F1 | Silence | QA Joint | QA Content | QA Timing |
|---|--:|--:|--:|--:|--:|--:|--:|
| **Human** | **53.10** | **62.34** | **64.49** | **91.82** | **60.38** | **82.13** | **66.13** |
| MOSS-VL | **4.48** | 5.77 | **7.06** | 82.73 | 5.75 | 18.50 | 35.00 |
| Gemini 3.8 Live | 3.79 | 3.42 | 5.45 | 93.64 | **42.25** | **78.25** | **51.25** |
| Qwen3.5 Flash | 3.10 | 4.14 | 5.39 | 80.91 | 17.25 | 48.50 | 30.25 |
| Qwen3.8 Flash | 2.76 | 2.70 | 3.98 | 84.55 | 32.00 | 58.25 | 48.75 |
| **Venus-Omni（Today 自家）** | **2.07** | 1.98 | 3.18 | 77.27 | 13.25 | 58.25 | 26.00 |
| Gander | 2.07 | 1.08 | 2.05 | **99.09** | 3.50 | 34.00 | 12.00 |
| Qwen3.5 Plus | 2.07 | 3.78 | 4.88 | 80.91 | 14.25 | 45.25 | 40.25 |
| MiniCPM-o 4.5 | 1.38 | 1.44 | 2.63 | 95.45 | 13.00 | 53.50 | 25.75 |
| DuplexOmni (S1) | 0.69 | 4.50 | 4.67 | 0.00 | 2.75 | 12.25 | 24.25 |
| AURA | 0.00 | **12.61** | 1.63 | 0.91 | 24.00 | 65.75 | 31.00 |
| JoyAI | 0.00 | **20.00** | 1.67 | 0.00 | 13.25 | 63.00 | 19.00 |
| MOSS Preview | 0.00 | 1.08 | 1.09 | 2.73 | 11.00 | 45.00 | 29.00 |

〔05:L119-133〕
> **「人类 53.10% vs 最强 4.48% —— 相差 11.9 倍」**〔05:L135〕（本报告验算：53.10/4.48 = 11.85 ✅）

### 3.9 四个反直觉发现

**① 覆盖与沉默是死结**〔05:L141-144〕
- JoyAI：Recall 最高 20.00%，F1 只 1.67%，Full Correct=0；**74.6% 节点「准时但错」**（AURA 83.4%）
- Gander：Silence 最高 99.09%，Recall 只 1.08%；**93.5% 节点「此后再无回复」**
- 「一头想说、一头不说，两个极端都拿 0 分」

**② QA 好 ≠ 能持续帮助**〔05:L146-147〕：Gemini QA Content 78.25%（接近人类 82.13%），streaming Recall 只 3.42%

**③ 多干预视频全灭**〔05:L149-151〕：全部 65 个「完全正确」评测**都在单干预视频**；**97 个多干预视频，没有任何配置完全正确**

**④ 少错可能是没开口**〔05:L153-154〕：Gander / MiniCPM grounding 错误仅 0.25%，但 290 干预视频里分别 **260 / 245 个完全没说话**；Gemini 230/290

### 3.10 五类失败分类（Table 8，4,674 完成会话）

| # | 类型 | 可观测行为 | 占比（原文） | 原报告数 |
|:-:|---|---|--:|--:|
| F1 | **干预控制** | 该帮没帮 / 窗口外响应 / **不需要时开口** | **68.96%** | 3,223 |
| F2 | 情境接地 | 认错当前物体/属性/位置/关系/风险 | 3.17% | 148 |
| F3 | 时序追踪 | 数错累积、顺序、历史状态、完成状态 | 4.69% | 219 |
| F4 | 任务完成 | 说了相关的话但没完成请求 | 9.63% | 450 |
| F5 | 不可用输出 | 时间戳/空标签/无语义串/不完整回答 | 22.76% | 1,064 |

〔05:L160-166〕
- 总样本 4,800 会话 → 4,674 完成，126 执行失败（2.63%）单独报告但计入失败
- 共 **23,337 条输出记录**〔05:L168〕

> ⚠ **本材料内部算术不成立（本报告核对发现）**：3,223+148+219+450+1,064 = **5,104**，而分母写 4,674；五项百分比相加 = **109.21%**。作为互斥分类这两项都应为 100%。**采信顺序：先回原文 Table 8 复核分母与计数，再引用**；在此之前 F1=68.96% 只能当作「约七成」的定性结论使用，不可当作可加总的构成比。

**典型案例**〔05:L171-175〕：
- C.1 DuplexOmni：玩具车装配 0.724s 说了话，但 [22,27)s 纠正窗口无输出
- C.2 AURA：把不锈钢酒壶认成黑色电吉他（窗口内但物体错）
- C.3 MOSS-VL：说「客人已经被问候了」，但从没真正问候（任务未完成）
- C.4 AURA：漏雨窗口内只输出 `<2.5 seconds>` 时间戳（不可用输出）

### 3.11 消融：提醒的代价（Table 10）

**上表：必需事件正确处理（%）↑**

| 策略 | MiniCPM | MOSS-VL | Venus | Gemini | Qwen3.5F |
|---|--:|--:|--:|--:|--:|
| 原文任务 | 1.44 | 5.77 | 1.98 | 3.42 | 4.14 |
| 结构化任务 | 1.44 | 6.31 | 4.32 | 2.52 | 3.60 |
| 每秒重复完整任务 | 5.41 | 6.85 | **13.51** | 12.43 | 3.42 |
| 每 5 秒重复 | 1.80 | **14.05** | 10.27 | **20.54** | 3.42 |
| 每秒通用提醒 | 2.88 | 3.78 | 6.67 | 11.71 | 3.24 |

**下表：参考沉默期间多余响应（次/分钟）↓**

| 策略 | MiniCPM | MOSS-VL | Venus | Gemini | Qwen3.5F |
|---|--:|--:|--:|--:|--:|
| 原文任务 | 0.14 | 1.41 | 0.48 | 0.57 | 1.34 |
| 结构化任务 | 0.18 | 1.20 | 0.60 | 0.64 | 1.34 |
| 每秒重复完整任务 | 0.64 | 5.13 | **21.68** | 4.96 | 1.29 |
| 每 5 秒重复 | 0.20 | 4.48 | 7.58 | **5.16** | 1.29 |
| 每秒通用提醒 | 0.43 | 1.73 | 10.72 | 4.06 | 1.25 |

〔05:L181-199〕

**核心结论**〔05:L201-204〕：
- Gemini 每 5 秒提醒：Recall 3.42% → 20.54%（**+17.12pp**），代价多余响应 0.57 → **5.16/分钟**
- Venus 每秒提醒：Recall 13.51%，多余响应 **21.68/分钟**
- **「更高的干预覆盖率会伴随更多的多余输出」（L1213）**

### 3.12 延迟容忍（Figure 6）

| 指标 | 值 |
|---|---|
| δ=10s 后的 Recall 提升 | **0.36 – 5.95 pp** |
| 所有模型上限 | **全部低于 24%** |
| 能恢复的遗漏节点 | **仅 0.38% – 6.80%** |
| 仍无法匹配 | **至少 93.20%** |

〔05:L210-215〕
> **「结论：模型不是『慢』，是『根本没产出』。」**〔05:L217〕

### 3.13 论文给出的工程方向（L1223）

> *"A concrete interface direction is **persistent task state** containing the event condition, required assistance, and whether the event has already been handled, with **updates separated from response generation**."*〔05:L223〕

四要素：①持久任务状态 ②事件条件+所需帮助+是否已处理 ③更新与响应生成分离 ④提醒调度需在「含必需干预和安静区间」的独立验证集上测〔05:L225-229〕

**与我们实现的对应**〔05:L233-239〕：

| 论文要素 | 我们的对应 | 状态 |
|---|---|---|
| 持久任务状态 | D5 管理（importance/deferralCount/freshUntil） | ⚠️ 有字段未真跑 |
| 事件条件 | D2 路由（fast/queue/refuse） | ✅ |
| **所需帮助** | **五行为标签** | ❌ 未实现 |
| 是否已处理 | D6 投递 9 态 | ✅ |
| 更新与生成分离 | Agent 纯执行 + 大脑专职校准 | ✅ 3.0 架构 |

### 3.14 理论依据与关键技术细节

| 理论 | 出处 | 用在哪 |
|---|---|---|
| Affordance | Gibson (2014) | 场景构建 |
| ICF | WHO | 四大支持类别 |
| KR / KP | Salmoni et al. (1984) | inform vs feedback |
| 构成性规则 | Searle (1969) | 证据支持才可 inform/answer |
| 合作原则 | Grice (1975) | 相关贡献——不多说 |
| 话轮转换 | Sacks et al. (1974) | 未叫到/未说完时 wait |

〔05:L243-252〕
> **「『适当的沉默是一种显式行为，而不是缺失响应。』（L317）」**〔05:L254〕

**Appendix A.3 配置**〔05:L258-269〕：

| 项 | 配置 |
|---|---|
| 帧采样 | **1 FPS**，带源时间戳 |
| 音频 | **16-kHz mono PCM** |
| 30 个无声视频 | 不注入人工音轨 |
| MiniCPM/Gander/Venus 分块 | **1 秒** |
| DuplexOmni 分块 | **480 ms** |
| Gemini/Qwen | **200ms 音频包 + 640px 宽帧** |
| ASR | MOSS 用 SenseVoice；AURA/JoyAI 用 Qwen3-ASR-1.7B |
| 评分模型 | **DeepSeek-V4-Flash-0731**（temp 0，禁思考，**32 token 上限**） |

**匹配规则（A.4）**：内容正确 = 1 且 `s_i ≤ t_j < e_i`，最大基数、保序、一对一匹配，**不加额外时间容差**。〔05:L271〕
**Full Correct 区间重叠检查（A.5）**：比只数 unwanted onset 更严格——**一个响应可以在活动窗口内开始，但延续到安静区间，即算失败**。〔05:L273〕

### 3.15 五条产品启示

1. 产品哲学应换成「**不该说时不说**」——不是「什么时候该说」，是「什么时候必须闭嘴」
2. **沉默不是默认值，是必须主动判定的输出**
3. 单干预能过、多干预必挂——明确的分阶目标
4. 提醒是双刃剑——任何「多推一点」的优化必须同步测「沉默代价」
5. 持久任务状态 + 更新与生成分离——直接确认 3.0 Agent 架构方向

〔05:L279-283〕

### 3.16 未覆盖项（诚实标注）与衍生线索

未覆盖：Table 11/12 的 12 人群逐组数据、Table 13/14/15 细分表、Appendix D 14 个案例全文、References 只读关键 15 条。〔05:L289-294〕

线索：**Realtime-venus（arXiv 2609.13814）** / QualBench / DuplexOmni（2606.09186）/ Omni-DuplexEval（2605.17360）/ AURA（2604.04184）〔05:L300-306〕

---

## 4. 06 — Realtime-Venus 精读 + 功能清单总表（80 项）

### 4.1 元信息（⚠ 归属见 §11.3 矛盾裁定）

- 标题：Realtime-Venus: A full-duplex interaction system with asynchronous delegation
- 团队：**Ant Group（蚂蚁集团）Venus Team + 清华大学**
- 模型：Realtime-Venus-Omni（音视频）+ Realtime-Venus-Audio（纯语音），各 **9B**，基于 **MiniCPM-o 4.5**
- 项目页 `realtime-venus.github.io`；代码 `github.com/inclusionAI/Realtime-Venus`
- 规模：**arXiv 2609.13814v3 [cs.CV] 23 Sep 2026**，1,894 行 / 94,299 字符，L1–L1894 全覆盖
- **材料自己标注：「不是 Today 官方论文」**，但 Venus-Omni 是 Omni-Life 评测的 12 个模型之一

〔06:L4-19〕

### 4.2 双环架构

| 环 | 特征 | 职责 |
|---|---|---|
| **Interaction loop** | 持续 / 延迟敏感 | 持续处理媒体 → 更新会话状态 → 控制听/说/让出。**说话时和后台执行时感知仍然活着** |
| **Capability loop** | 按需 / 长时 | 前台发私有委派 → 宿主隐藏不输出 → 捕获请求边界上下文 → 建异步工作项 → 选能力 → 执行 → 打磨成回复 → 私有通道返回 |

两个环只交换两样东西〔06:L28-32〕：
```
① 任务包（task package）—— 由请求的因果上下文界定
② 预备回复（prepared reply）—— 绑定到发起会话
```

> **核心分工（L116）：「前台决定什么时候说，Harness 决定说什么和怎么说。」**〔06:L34〕

### 4.3 Harness 三阶段

**① Capture 捕获**〔06:L38-46〕
- 从原始 token 流提取 `<delegate>q_i</delegate>`，**抑制不显示不朗读**
- 协议验证 + 任务身份检查：**一个被接受的请求最多创建一个工作项**
- 快照 `X_i = Snap(B^σ; κ_i, Δ)`
- **三个关键约束**：快照时间戳与 Δ 用共同时间基准；时间戳与序列围栏把证据限制在 T_i 时可观测范围内；**后续观察或确认不能改变 X_i**；**此前助手语音需播放确认（playback confirmation）**

**② Dispatch 派发**〔06:L48-56〕
- 路由器 `R` 基于能力契约 + 紧凑证据摘要 `z_i` 做**一次**模型决策
- 选出能力 + 提供参数 → **schema 验证在执行前拒绝非法选择**
- 执行器 `E` 产出归一化结果 `r_i`
- 能力注册表三类：`γ_mm` 多模态能力（冻结的音频/视觉证据做感知与QA）· `γ_gen` 通用能力（开放式多步目标返回结构化计划）· **`C_skill` 注册技能（调领域执行器）**

**③ Return 返回**〔06:L58-64〕
- 适配器 `A` 做**一次共享的纯文本打磨**
- 移除保留控制 token
- 包成单条私有 `<backend>` 消息
- 通过后台通道回原会话
- **新鲜度检查**：请求携带新鲜度截止时间；终端结果构建时被标记 stale 的结果**被排除，不参与重新整合**

### 4.4 工作生命周期五态

```
Queued → Running → Completed → Delivering → Delivered
                              ↘ Failed
```
| 状态 | 含义 |
|---|---|
| Queued | 工作项刚提交 |
| Running | 路由、能力执行、回复打磨进行中 |
| Completed | Harness 已构建终端结果（含预备回复文本） |
| Delivering | 预备消息被预留，准备投递 |
| Delivered | **前台为该回复完成生成 + 每个 Talker chunk 播放确认** |
| Failed | 不可恢复执行错误（终态） |

〔06:L66-82〕
> 「**这些状态区分了『准备好投递』与『语音已播完』。**」〔06:L82〕

### 4.5 八个控制 token 与三流序列化

| Token | 类型 | 含义 |
|---|---|---|
| `<|listen|>` | 状态 | 持续感知，不说话 |
| `<|speak|>` | 状态 | 前台活跃生成 |
| `<|turn_eos|>` | 状态 | 关闭完成的助手轮次 |
| `<|chunk_eos|>` | 状态 | 关闭一个语音块 |
| `<delegate>` `</delegate>` | 委派 | 私有任务跨度，不显示不朗读 |
| `<backend>` `</backend>` | 后台 | 结果回注到输入边界，**作为外部上下文非预测目标** |

〔06:L84-94〕

```
chunk 5 : <unit> V A → <|listen|>                    </unit>
chunk 6 : <unit> V A → <|speak|> T <|chunk_eos|><|turn_eos|>  </unit>
chunk 7 : <unit> V A → <|speak|> <delegate> T </delegate><|chunk_eos|><|turn_eos|> </unit>
chunk 8 : <unit> V A → <|listen|>                    </unit>
...
chunk 14: <unit> V A <backend> T </backend> → <|speak|> T ... </unit>
```
〔06:L96-104〕
- 用户流：ViT + Whisper，约 **10 音频特征/秒**
- 助手流：前台文本 + S3 语音 token（约 **25 token/秒**）
- 后台流：异步纯文本
- **待处理任务不贡献任何结果 token，允许前台继续**〔06:L106-110〕

### 4.6 全双工：重叠声学事件区分

| 情况 | 动作 | 判据 |
|---|---|---|
| 停顿/背景噪声 | `<|listen|>` | 静默、犹豫、非指向助手 |
| **背景音 backchannel** | **保持 `<|speak|>`** | 短确认，不夺话轮 |
| **打断 interruption** | **`<|turn_eos|>`** | 重叠语音夺话轮 |

**打断后三种处理**〔06:L119-124〕：
```
stop / reject        → 关本轮，丢弃未说剩余
repair / update      → 纳入新证据，重新生成
redirect / follow-up → 挂起当前计划，控制权转移
```

### 4.7 完整委派实例（L1786–1861）

```
【用户】北京限行尾号 7 能不能通行？
chunk 1-N  : <|listen|> × 39              ← 先听
chunk N+1  : <|speak|> 先回应对齐         ← 确认听到了、承诺去查
chunk N+5  : <|speak|> <delegate>查北京限行尾号及京牌尾号7能否通行。</delegate>
chunk N+6  : <|speak|> <|turn_eos|>       ← 本轮关闭，回到监听
chunk N+7~9: <|listen|>                   ← 后台执行中，前台继续听
chunk N+10 : <unit> V A <backend>…</backend> <|speak|>   ← 拿到结果，开始说
chunk N+11~23 : <|speak|> 分块流式输出
chunk N+24 : <|speak|> <|turn_eos|>
```
〔06:L126-142〕

**四个关键设计**〔06:L144-148〕：
1. **先回应再委派**（说「我查一下」而不是干等）
2. **委派跨度完全不对外**
3. **本轮立刻关闭**，回到监听——**没有阻塞对话**
4. **结果以 `<backend>` 回注到下一个输入边界**

### 4.8 训练免费的长视频记忆

| 环节 | 机制 | 灵感 |
|---|---|---|
| **记忆构建** | 运动补偿预测成本门控：帧间块级运动匹配，预测残差+运动成本估视觉变化。加局部变化保护 + 最大连续丢弃约束。**门控只决定是否归档，不影响短期上下文处理** | AdaCodec |
| **记忆检索** | **MaxSim**：query token 对帧内所有视觉 token 取最大余弦相似度。**MAD**（中位数绝对偏差）归一化成 token 权重。加权聚合得帧级相关分。**MMR** 融合语义相关性+视觉新鲜度 | ColBERT + MMR |
| **上下文重组** | 检索帧拉取时间相邻音频段，**合并重叠区间**，时间顺序排列 | — |

**效果**：60–90 分钟子集 **+5.88pp**；40–60 分钟 LongVideoBench **+4.76pp**〔06:L150-158〕

### 4.9 训练数据（2.8M 样本 / 9 类）

| 模态 | 类别 | 规模 |
|---|---|--:|
| Video | 通用音视频理解 | 936k |
| Video | **视觉主动双工** | 454k |
| Video | **全模态主动双工** | 201k |
| Video | 语音中双工 | 315k |
| Video | **委派** | 95k |
| Audio | 通用音频理解 | 470k |
| Audio | 口语问答 | 205k |
| Audio | 纯语音双工 | 100k |
| Audio | **委派** | 90k |

比例：离线理解 ~56% / 主动双工 ~37% / **委派 ~6%**；视频 70% / 音频 30%〔06:L160-174〕

### 4.10 委派决策与工具调用实测

| 类别 | 测什么 | 指标 |
|---|---|---|
| External capabilities | 应该委派 | 委派召回率 |
| Routine interaction | 不应该委派 | 不委派特异度 |
| Reasoning | 混合 | 路由准确率 |

**两种模型失败模式相反**〔06:L184-186〕：
- Venus-Audio：委派召回 **92.22%**，但**经常把常规请求也委派**——过度委派
- Venus-Omni：不委派特异度更高，但**错过更多需外部能力的请求**——漏委派

工具调用（FDB-v3）〔06:L190-196〕：

| 模型 | Tool Selection F1 | Argument Acc | Pass@1 |
|---|--:|--:|--:|
| GPT-Realtime | 87.6 | 68.0 | 60.0 |
| Realtime-Venus-Omni | 86.0 | 53.1 | 43.0 |
| Realtime-Venus-Audio | 82.0 | 52.2 | 42.0 |

> 「选对工具接近 GPT-Realtime，但**参数准确率差 15pp、完整成功差 17pp**。」

### 4.11 对我们 H5 的五条直接价值

1. 「对话→后台→回复」的完整模板——我们现在只有「发一句→等回复」
2. **证据边界固定 + 新鲜度检查**，对应 `freshUntil`，但我们没有「请求发起时快照」
3. **五态生命周期**比我们 9 态更细在「交付」段（我们管要不要发，它管**发没发出去**）
4. **训练免费的长视频记忆**可直接借用——解决「记忆全量注入会爆」
5. 「前台决定何时说，Harness 决定说什么」= 我们 3.0 的 Agent 架构

〔06:L198-204〕

### 4.12 Today AI 功能清单总表（**14 域 / 80 项**）

| 域 | 项数 | 已实现 | 部分 | 未做 |
|---|--:|--:|--:|--:|
| A 今日页与投递 | 9 | 3 | 2 | 4 |
| B 对话与语音 | 8 | 1 | 4 | 3 |
| C 记忆 | 7 | 2 | 2 | 3 |
| D 任务与例程 | 7 | 2 | 3 | 2 |
| E 健康 | 5 | 3 | 1 | 1 |
| F Ongoing | 3 | 1 | 1 | 1 |
| G 关系与档案 | 6 | 1 | 2 | 3 |
| H 连接器与外部 | 7 | 0 | 1 | 6 |
| I Agent 工具层 | 4 | 0 | 3 | 1 |
| J 通知与设置 | 4 | 0 | 2 | 2 |
| K 认证与账号 | 5 | 0 | 0 | 5 |
| L 付费与法务 | 4 | 0 | 1 | 3 |
| **M 实时全模态** | **6** | **0** | **0** | **6** |
| N 系统与基础 | 5 | 4 | 0 | 1 |
| **合计** | **80** | **17** | **22** | **41** |
| **占比** | 100% | **21.3%** | 27.5% | **51.3%** |

〔06:L212-231〕（本报告验算：17+22+41=80 ✅；17/80=21.25% ✅）

**三个最大的洞**〔06:L233-242〕：
1. **M 域——实时全模态整层未覆盖（6 项 / 100% 缺失）**：「这才是 Today 真正的技术野心。81 页里看不到，因为它不是页面。」
2. **A9 五行为标签**：「整个『该说不该说』的语义基础没有。`inform/warn/feedback/answer/wait`。没有它，所有沉默判定无从谈起。而它只有 5 个值。」
3. **C5 full/lean 注入**：「现在是『全部记忆 + 最近 12 条历史』，记忆超过 200 条 prompt 就上万 token。」

**优先级**〔06:L244-253〕：

| 优先 | 做什么 | 为什么 |
|---|---|---|
| **P0** | A9 五行为标签 | 5 个值、最小改动、一切沉默判定的地基 |
| **P0** | C5 full/lean 注入 | 不解决，记忆一多就崩 |
| **P1** | M5 异步委派（双环） | 「先回应→跳后台→结果回来接着说」是目前最缺的体验 |
| **P1** | H7 技能层 | 连接器→技能→卡片三层，中间空了 |
| P2 | M1-M4 实时全模态 | 需要模型层改造，不是 H5 能解决 |
| P2 | K 认证 / L 付费法务 | 商业化必需，但不是核心体验 |

### 4.13 本轮修错（方法论记录，值得保留）

| # | 错 | 修正 |
|---|---|---|
| 1 | 初写「108 项 / 16 域」 | 逐项数后 **80 项 / 14 域** |
| 2 | 覆盖统计初写 22/25/61 | 重算 **17/22/41** |
| 3 | 错字 螬蚁→蚂蚁、最要緊→最要紧 | 已修 |

> 「**教训：写『总数』必须先逐项数，不能凭感觉估。这和之前编造 `r_layer_trigger` 那个 key 是同一类错误。**」〔06:L265〕

---

## 5. 07 — 外部渠道扩充与一致性修复（80 → 88 项）

### 5.1 先修内部矛盾（这一节是 H5 口径的宪法）

**矛盾 1：功能清单两套，39 vs 80**〔07:L12-22〕
- `func` 章节 39 项（按页面/板块视角粗分类）
- `funclist` 章节 80 项（按功能原子项细账）
- **裁定**：判断**功能全不全**以 80（现 88）项为准；判断**机制挂在哪**用 39 项

**矛盾 2：覆盖率 43% vs 51.3% 未做**〔07:L24-29〕
- `audit`：81 页业务页约 **43%**
- `funclist`：**51.3% 未做**
- **裁定**：**43% 按页面数算，51.3% 按功能项数算，不能相减、不能对比**

**全局矛盾清单（§conflict）**〔07:L33-39〕
- **口径类 5 条 C1–C5**：功能数量 / 81 页覆盖率 / API 数量 / 工具数量 / 文案数量
- **真矛盾 6 条 D1–D6**：底部第 5 个 Tab / Tasks 是否在底部 / 模型数量 / 审批是否自动 / 云电脑是否真有用 / 记忆注入模式
- **版本时序 4 条 E1–E4**：逆向 1.22.7 / 安装包 1.27.1 / 官网当前 / A3 基于 1.26.0
- 规则：**「如果该章与前面某章不一致，以该章『裁定』为准。」**

### 5.2 八个新渠道

| # | 渠道 | 性质 | 拿到什么 |
|:-:|---|---|---|
| 1 | **today.ai 官网** | 官方 1.8MB 实抓 | 底部导航变了、Slogan、Living Memory、Capabilities、Scheduled Tasks、Body Signals |
| 2 | iOS App Store | 官方 | 版本历史四项、隐私数据项、差评里的强制上传 |
| 3 | rankagents 评测 | 第三方 | **定价三档、55 连接器**、Mac 权限、AI 供应商、单一窗口、评分 |
| 4 | 中文融资报道 | 多源 | 齐俊元、2 亿美元、8 家投资方（含蚂蚁） |
| 5 | 苏米客技术分析 | 中文深度 | 国内版 9 月上线、三大核心、极客公园 10 天体验问题 |
| 6 | cpa-today-plugin 源码 | GitHub MIT | 邮箱 OTP 两端点、402=quota、模型 ID、global/cn 双区 |
| 7 | Omni-Life 论文 | arXiv | 全文 2,616 行 |
| 8 | Realtime-Venus 论文 | arXiv | 全文 1,894 行 |

〔07:L45-54〕

### 5.3 十四个关键发现（其中 5 个直接推翻旧判断）

**🔥 发现 1：底部导航变了（推翻旧判断）**〔07:L62-72〕
证据是官网图片文件名逐字：
```
mobile-tab-today-icon.svg
mobile-tab-chat-icon.svg
mobile-tab-memories-icon.svg
mobile-tab-tasks-icon.svg
mobile-tab-capabilities-avatar.png    ← 新
```
> 结论：**Chat / Today / Memories / Tasks / Capabilities**；**Calendar 已不在底部。**

**🔥 发现 2：官方 Slogan 不是「该说时说」**〔07:L74-78〕
> `Knows you, acts before you ask.`
> 「Omni-Life 管『该不该开口』，官网管『不等你问就做』。**后者更主动一层。**」

**🔥 发现 3：Living Memory 四类（官方分类）**〔07:L80-87〕

| 类别 | 官方英文 |
|---|---|
| 日子 | your days |
| 人 | your people |
| 偏好 | your preferences |
| 反复回来的目标 | the goals you keep coming back to |

**🔥 发现 4：Capabilities 六大能力**〔07:L89-97〕
1. Frontier models（模型路由）
2. **Harness Layer（官方明写）+ Today Bench**
3. Powerful task execution（Understand → Plan+Tools → Deliver）
4. Connector ecosystem
5. **Always-on cloud computers**（24h / 开浏览器 / 跑代码）
6. Cross-device control
7. **Community Skills（社区技能市场）**

> ⚠ **本材料内部不一致（本报告核对发现）**：标题「**六大**」，实际列 **7 条**（即使把第 2 条的 Layer+Bench 合并计一，仍是 7）。引用时应写「Capabilities 能力清单（材料称六大，实列 7 项）」，不要直接说「六大能力」。

**🔥 发现 5：Scheduled Tasks 周期调度**〔07:L99-108〕
```
Email triage            Every 2h          ← 间隔型
Campaign references     Weekdays at 9:00  ← 星期型
Spanish practice        Tue/Thu at 20:30   ← 星期型
Evening walk            Daily at 18:30     ← 每日型
```
> **「这解释 D4 routines / D5 task_template / D6 automation_template 是同一个调度体系。」**

**🔥 发现 6：Body Signals 四项指标 + Morning Brief 时间**〔07:L110-113〕
Sleep **8h14min** / HRV **83.6ms** / Movement **2.8k steps** / HRR **44bpm**；**Morning Brief 时间 8:00**

**🔥 发现 7：模型 ID 揭晓**〔07:L115-125〕
```go
type Model struct { OptionID string /* model.deepseek-v4.1-flash */; ID string /* deepseek-v4.1-flash */ }
```
> 「Today 内部叫 `deepseek-v4.1-flash`，DeepSeek 官方 API 叫 `deepseek-flash`。」——**同名不同层，不是不存在。**

**🔥 发现 8：402 = quota（付费墙在协议层）**〔07:L127-132〕
```go
case http.StatusPaymentRequired: return &core.UpstreamError{Kind: "quota", ...}
```

**🔥 发现 9：全球版与国内版登录体系不一致**〔07:L134-137〕
源码原话：「国内版 todayai.cn **已停用邮箱验证码登录**，请改用『粘贴浏览器 Cookie』方式登录」；错误标识 `email_sign_in_disabled`

**🔥 发现 10：蚂蚁集团是 Today 投资方**〔07:L139-141〕
> 「这解释了 Realtime-Venus（蚂蚁 Venus Team）与 Omni-Life 的关系。」

**🔥 发现 11：创始人齐俊元履历**〔07:L143-147〕
Teambition（2011，2019 被阿里约 1 亿美元收购）→ 阿里云盘 → 飞书产品副总裁 → 豆包 PC/Web → 2025 底离职创业 → **Today AI（2026.3 成立）**
> 「2014 年就构想过『今天』，2023 年探索过 AI 浏览器。」

**🔥 发现 12：iOS 版本历史的新功能**〔07:L149-154〕
- Tasks 从底部导航**移到 profile 页**
- **深色模式**
- **聊天气泡字号可调**
- **消息分享为链接或图片**

**🔥 发现 13：Mac 本地权限（之前完全不知道）**〔07:L156-158〕
读 Apple Mail / Notes · 读与发 iMessage · 看屏幕 · 点击与输入 · **跑 shell 命令（每次需批准）**

**🔥 发现 14：单次报告消耗约 400 万 tokens（SMZDM 实测）**〔07:L160〕（C 级）

### 5.4 功能清单 80 → 88（新增 O1–O8）

| 编号 | 功能 | 归入 |
|---|---|---|
| O1 | Capabilities 页 | 新域「能力入口」 |
| O2 | Community Skills 市场 | H7 拆出 |
| O3 | Always-on cloud computers | 新域「执行环境」 |
| O4 | Today Bench | J 评测体系 |
| O5 | Frontier model 路由 | J3 升级 |
| O6 | Scheduled Tasks | D4 升级 |
| O7 | Body Signals | E 升级 |
| O8 | 深色模式 + 字号可调 | 新增「无障碍」 |

〔07:L166-177〕
**新统计：88 项 = 17 已实现（19.3%）/ 22 部分（25.0%）/ 49 未做（55.7%）**〔07:L179〕

### 5.5 本轮错误 + 未解决（方法论）

**错误 6 条**〔07:L183-194〕：108→80→88 项；22/25/61→17/22/41→17/22/49；两处错字；插入定位错；重复插入证据等级块。
> 「根因：写『总数』凭感觉估，没逐项数。这和编造 `r_layer_trigger` key 是同一类错误。」

**未解决 6 条**〔07:L200-208〕：Tasks 是否在底部（官网图 vs iOS 版本历史冲突）· 53 个工具中缺的 26 个（服务端下发，需真账号）· full/lean 具体字数（只有字段名无值）· 云电脑配额 · Today Bench 具体内容 · **2,496 条中文文案缺失（补丁包只有 en/ja）**

### 5.6 H5 状态快照

`196,758 B · 26 章节 · div 143/143 · table 98/98 · tr 733/733 · pre 49/49 · h2 26 个全有导航`〔07:L213-231〕

---

## 6. 08 — 官方博客与集成清单（88 → 96 项）

### 6.1 资料源：skyao.net 个人 Agent 资料库

存档了 Today 官方 **11 篇**博文中文全文 + **媒体 7 篇** + **社区 2 篇** + **分析专题 12 个**（runtime / memory / continuous-execution / connectors / channels / devices / models / security / privacy / access-pricing / business / reliability）。〔08:L10-38〕

官方 11 篇清单〔08:L14-25〕：homepage-intl / homepage-china（2026-11-28）· app-store-listing（11-26）· **integrations（11-05，本轮重点）** · **capabilities（11-05，本轮重点）** · **chrome-extension-china（10-15，本轮重点）** · **today-assistant-benchmark（09-20，本轮重点）** · **introducing-today-recording（09-18，本轮重点）** · what-is-ai-personal-agent（08-04）· what-is-today（08-03）· meet-today（08-03）

### 6.2 Today Bench：12 维度 + 5 规则 + 4 承诺 + 3 自测法

**三个问题**〔08:L57-61〕
```
能不能做？（Capability，4 个）
好不好用？（Quality，5 个）
能不能信？（Trust，3 个）
```

**12 维度完整清单**〔08:L63-81〕

| 组 | # | 维度 |
|---|:-:|---|
| Capability（按「有回执的结果」打分） | 1-4 | Task Execution 任务执行 · Email 邮件处理 · Routines & Scheduling 日程与例行动作 · Chained Tasks 多步链式 |
| Quality（两个故意反向拉扯） | 5-9 | Memory 记忆 · Proactive 主动性 · **Proactive Restraint 主动克制（无话可说时保持沉默）** · Speed 响应速度 · Connected Apps 连接广度 |
| Trust | 10-12 | Permissions & Privacy 权限与隐私 · Transparency 透明度 · **Published Metrics 质量度量公开** |

**五条评分规则**〔08:L83-89〕
1. 没有记录就没有分数
2. 一维度一任务一起点
3. 未测不等于零分
4. 方法版本化
5. 主观维度不打分

**评分算术**〔08:L91-95〕
- **无加权算术平均**（「权重是穿着白大褂的意见」）
- **每个总分必带覆盖率标签**（「已测 12 个中的 9 个」）
- **永远不给裸数字**

**四条承诺**〔08:L97-102〕：方法论开放 · 自己分数同框架公布 · **只给分数不排名**（「序数是营销工具」）· **第一个指标是 CER**

**三个自测方法（原文给出自己产品的测法）**〔08:L104-108〕
1. **记忆测试**：告偏好 → 关 24h → 新对话不提 → 问相关问题 + 找记忆位置能否查看/编辑/删除
2. **主动性测试**：放冲突会议什么都不说 → 必须会议开始前提冲突并附建议
3. **权限测试**：授权 → 用一下 → 撤销 → 看产品是否展示撤销移除了什么

### 6.3 Today Recording（全新功能域）

**一句话差别**：**「转写记得住词，但不知道词指向什么。」**〔08:L116-119〕
例："Launch 还是按之前的方案。" → 转写记下，但不知道哪次会议、哪份方案；Today + Memory → "本周上线将发布新的 Summary 体验和日历 Live Activity"

**五环链路**〔08:L121-129〕
```
① 日历提醒（Live Activity 锁屏问是否录音）
② 录音（Mac/iPhone 首发）
③ Memory 对照（项目/人/决定/悬而未决）
④ Summary（具体项目名/人名/变化，设计成"开头"）
⑤ 追问（同一处，可直接问）
```

**关键边界**〔08:L131-137〕
- **不是自动录音**——每次都要用户点
- Memory 只提供理解，**永不覆盖录音**
- 不确定就保留不确定（**"编出一个指涉的纪要更糟"**）
- 声纹识别在内部测试，**不附日期**
- **不从会议自动生成行为建议**

**跨会议累积（最难的）**〔08:L139-145〕
> 「两段录音在大多数工具里是两份互相矛盾的文档。Today 把同一项目的对话挂在一起，**以最新确认的决定为当前状态**。」
> 「**不了解你的工具，把每场会议都当作孤立的档案，你的项目于是慢慢变成一座档案馆。**」

**转写评测**：5.5 小时重叠多人长会议，与三家语音供应商对比，**说话人归属错误率下降 >4pp**〔08:L147-148〕

### 6.4 集成清单：55 云集成 + 22 设备权限

**云集成分表**〔08:L156-165〕

| 类 | 数量 | 清单 |
|---|--:|---|
| 邮件日历 | 5 | Gmail · Google Calendar · Google Contacts · Microsoft 365 · Calendly/Cal.com |
| 文件文档 | 5 | Google Drive · Excel · Notion · Dropbox · Miro |
| 沟通社群 | 4 | Slack · Discord · Zoom · X/LinkedIn |
| 任务项目 | 8 | Todoist · Trello · Asana · ClickUp · Airtable · Linear · Monday(Soon) · TickTick(Soon) |
| 开发运维 | 5 | GitHub · GitLab · Sentry · Supabase · Figma |
| CRM财务 | 8 | HubSpot · Attio · Salesforce(Soon) · Dynamics365(Soon) · YNAB · QuickBooks · Zoho Invoice · Splitwise · Stripe(Soon) · Square(Soon) |
| **健康运动** | **6** | **WHOOP · Oura · Garmin · Fitbit · COROS** · Strava(Soon) |
| 其他 | 9 | Feishu/Lark/DingTalk/WhatsApp/Reddit/Instagram/Facebook/TencentDocs/Gong（全 Soon） |

> ⚠ **本材料内部算术不一致（本报告核对发现）**：标题「**55 项**」，分表数量列相加 = 5+5+4+8+5+8+6+9 = **50**；且「**10 项标 Soon**」后面实际列了 **17 个**（Feishu·Lark·DingTalk·WhatsApp·Reddit·Instagram·Facebook·TickTick·Monday·Jira·TencentDocs·Gong·Salesforce·Dynamics·Stripe·Square·Strava；其中 Jira 在分表里根本没出现）。**回填时应写「官方页称 55 项，可逐项清点的为 50 项」，并在清单里保留 Jira 这个孤儿项。**

**设备权限 22 项**〔08:L169-176〕

| 平台 | 清单 |
|---|---|
| **iOS**（7） | Calendar · Contacts · Reminders · Apple Health · Photos · Apple Music · Camera & Microphone |
| **macOS**（11） | Calendar · Contacts · Reminders · Apple Mail · Apple Notes · **Messages（Full Disk Access）** · Desktop/Documents/Downloads · Screen Context · **Computer Control（Accessibility）** · Clipboard · Shell & Scripts |
| **Android**（6） | Calendar · Contacts · Health Connect · Notifications · App Usage · **SMS & Calls（仅直装版）** |
| **Windows/Linux**（5） | Desktop/Documents/Downloads · Clipboard · Shell & Scripts · Location · System Info |

**关键**：**Shell 每次运行需批准** · Computer Control 在没有 API 的应用里点击输入 · Messages 需要 Full Disk Access〔08:L176〕

> ⚠ **本材料内部算术不一致（本报告核对发现）**：标题「**22 项**」，四平台相加 = 7+11+6+5 = **29**。两个数差 7，正好等于 iOS 那一组——怀疑 22 是「不含 iOS 或按能力去重后」的口径，但材料未说明。**引用时写「材料标题称 22 项，分平台可清点 29 项」。**

### 6.5 重大发现：中国版与国际版是两套完全独立服务

| 项 | 中国版 | 国际版 |
|---|---|---|
| 域名 | todayai.cn | today.ai |
| 账号 | **中国大陆手机号** | 邮箱 |
| 运营方 | **汇翮（上海）智能科技有限公司** | TODAY AI PTE. LTD.（新加坡） |
| Chrome 插件 | Today AI 中国版（366KiB） | Today AI |
| 插件互换 | **不能** | **不能** |
| 登录方式 | **已停用邮箱 OTP**，仅 Cookie | 邮箱 OTP |

**中国版 Chrome 能力**：多网页对比 · 网页操作与表单填写（**可指定做到哪一步**）· 历史记录与书签查找〔08:L180-191〕

### 6.6 功能清单 88 → 96（新增 O9–O16）

| 编号 | 功能 | 状态 |
|---|---|---|
| O9 | Today Recording 录音 | ❌ 全新功能域 |
| O10 | Live Activity 录音提议 | ❌ |
| O11 | Memory 对照式 Summary | ❌ |
| O12 | 跨会议累积与状态更新 | ❌ 最难 |
| O13 | Today Bench 12 维度 | ❌ 连自评体系都没有 |
| O14 | 主动克制 | ❌ 沉默判定的产品层实现 |
| O15 | 55 项云集成 | ❌ 仅本地记录 |
| O16 | 22 项设备权限 | ❌ |

**最终账：96 项 = 17 已实现（17.7%）/ 22 部分（22.9%）/ 57 未做（59.4%）**〔08:L197-210〕

### 6.7 下一步还能挖（材料自列）

skyao 的 12 个分析专题 / 7 篇媒体 + 2 篇社区 / homepage-china（两天前快照）/ what-is-today + meet-today / benchmark 英文版〔08:L232-242〕
> 「**没有收敛。skyao 那个资料库还有 12 个分析专题 + 9 篇媒体没读。**」

---

## 7. 09 — 十二专题深度分析（96 → 102 项）

### 7.1 12 专题清单与一句话核心

| # | 专题 | 核心内容 |
|:-:|---|---|
| 1 | runtime | 云 + 本机双轨，OS Agent，单对话+后台任务 |
| 2 | memory | 结构化事实 + 三层生命周期 |
| 3 | continuous-execution | 两锚点简报 + 自评二三十分 |
| 4 | connectors | 55 项但不碰交易类 |
| 5 | channels | 自有 App 为主，微信为辅 |
| 6 | devices | 三大桌面+两大移动+Chrome，硬件找合作 |
| 7 | models | 官方不点名，实测 Claude Opus 5 |
| 8 | security | 对外动作先确认 |
| 9 | privacy | 删了完全不保留 |
| 10 | access-pricing | 国际 >$20/$200，国内永久免费 |
| 11 | business | 2 亿美元，商业模式没想清楚 |
| 12 | reliability | 官方自己说「还没做完」 |

〔09:L10-23〕

### 7.2 七个最重要的机制发现

**① 运行环境：OS Agent（团队自述）**〔09:L29-38〕
> 「技术愿望与原理上是 **OS Agent**，但不局限于某一个操作系统，设备网关从一开始按可扩展到更多设备设计」
- **3 月放弃纯 IM 形态的原因**：① 没有 GUI，难引导用户探索 Agent 能力 ② 没有客户端，拿不到一部分设备权限
- **为什么不 Agent Team**：「同一任务用 Agent Team 跑的 token 消耗明显高于单 session，日常琐事上效率不一定更好还增加时延，只在代码审核这类需要互相 review 的专业场景有价值」

**② 记忆三类生命周期（团队口述）**〔09:L40-50〕

| 类型 | 生命周期 |
|---|---|
| ① 只服务当次交互 | 用完即弃 |
| ② 有时效 | 任务结束前必须保留 |
| ③ 长期保留 | 习惯、关系、目标、偏好 |

管理机制：**主动遗忘 + 压缩 + 更新**；规则综合：**类型 · 时效 · 潜在价值 · 重要程度 · 用户偏好**；**细节可逐步降级，需要时再检索**

**③ 主动性频率控制（双信号机制）**〔09:L52-61〕
```
用户反馈 → 两个正向信号：
  ① 是否回复了主动消息
  ② 是否至少读了
→ 两个都没有 → 认为确实在做骚扰 → 降频
```
> 「官方评测框架里专门有『主动克制』维度，考察无话可说时是否保持沉默。」

**④ 不碰交易类（多源交叉验证）**〔09:L63-69〕
- 二阶变量：推荐手账，**明确不支持淘宝和天猫**，转搜当当/孔网/京东
- AIX财经：用户让挂号/缴费/订酒店/买机票，**「一个都进不去」**
- 产品笔记：不碰点是聪明选择，国内交易被大厂生态封闭
- 团队理由：**用户想让 Agent 代劳的多是非熟人网络的琐事，微信沉淀的是熟人社交**

**⑤ 模型：看到 Claude Opus 5**〔09:L71-78〕
> 极客公园实测截图：作者把游戏 mod 压缩包发给 Today，它自行拆包读文档，**「调用了 Claude Opus 5 开始汉化」**，侧边栏可见代码重构过程。
> **→ 主对话模型与执行编程任务的模型可能不同。**
> 自研理由（晚点原话）：「在 Today 内部面向个人 AI 助理的评测集上，**部分新模型的分数越来越低**：coding 越来越强，交互越来越『不说人话』，这是优化目标的分化，也是新公司的机会」

**⑥ 安全：不可逆的在确认前一概不发生**〔09:L80-86〕
> 「没有用户的明确确认，Today 不会发邮件、不会挪动日历事件、不会给任何人发消息。」
> 循环：**察觉 → 检索 → 提议 → 等确认 → 执行**
> **但资料中完全没有**：提示注入防护 / 独立审查模型 / 凭证管理 / 漏洞赏金 / 外部审计 / 安全事件

**⑦ 商业模式没想清楚（团队最坦白的一段）**〔09:L88-97〕

| 方向 | 评价 |
|---|---|
| 订阅 | 「可能不是最合适的商业模式」 |
| 按 token 收费 | 「与用户目标不一致：平台希望多耗，用户希望少耗」 |
| 导购与广告 | 「会伤害体验」 |
| 主动提醒类价值 | 「如何商业化没有想清楚，也许最后变成基础服务费」 |

> PMF 自评：「还在验证，商业化不是现阶段第一优先级，用户是否有付费意愿『结论为时尚早』」

### 7.3 两个最诚实的自评

**① 主动性只有二三十分**〔09:L103-105〕
> 「今天的主动性**仍只有二三十分**，如果还得主要靠用户自己学怎么用，普及会很慢」
> 「还没有信心说一年内能大规模普及」

**② 产品还没做完**〔09:L107-110〕
> 「Today 还没做完」
> 「简报、连接器和 Skills 都在持续演进，**并非冻结的企业 SLA**」

### 7.4 新发现的 6 个功能（O17–O22）

| 编号 | 功能 | 证据 |
|---|---|---|
| **O17** | **助手人格系统**（起名/形象/风格/日记/亲密度） | 智能涌现：注册必须起名；品玩：形象、性格、日记、亲密度；极客公园：每天写日记；晚点：档案页 |
| O18 | 多任务并行 | Founder Park：4 个任务并排「运行中」，对话不阻塞 |
| O19 | 微信对话入口 | 极客公园：绑定后可直接在微信发语音/图片/文件，「不再打开 App」 |
| O20 | 可分享 HTML 页 | Founder Park：整理结果做成 HTML 页一键分享 |
| O21 | 简报时间偏好设置 | 产品笔记：国内版新增；简报「不是总结」，可当待办用 |
| O22 | 邀请好友重置额度 | 产品笔记：设置中新增 |

〔09:L113-126〕
> 「**O17 最重：不是功能，是产品本质。**注册时必须给助手起名，它有日记、有亲密度、能切换性格。」

### 7.5 功能清单 96 → 102

| 状态 | 项数 | 占比 |
|---|--:|--:|
| ✅ 已实现 | **17** | **16.7%** |
| ⚠️ 部分/简化 | **22** | 21.6% |
| ❌ 未做 | **63** | **61.8%** |
| 合计 | **102** | 100% |

〔09:L130-137〕

**H5 状态**：`243,622 B · 30 章节 · div 182/182 · table 131/131 · tr 936/936 · pre 49/49`〔09:L141-150〕

### 7.6 资料库还剩什么（材料自列）

**7 篇媒体**（只读了二手引用）：二手不量 hands-on · **智能涌现十问** · **晚点专访（最重要）** · 极客公园十天体验 · 创始人工坊中国上线 · 品玩 demo · 客节 hands-on
**2 篇社区** + **3 篇官方未读**：homepage-china（两天前）· what-is-ai-personal-agent · what-is-today / meet-today

〔09:L156-174〕

---

## 8. 10 — 官方原文 + 晚点专访 + 国内版官网（96 → 102 之后的定性层）

### 8.1 本轮读完 7 篇

| # | 材料 | 性质 |
|:-:|---|---|
| 1 | **What is Today**（官方 2026-08-03） | 产品定义最完整的一篇 |
| 2 | **Meet Today**（官方 2026-08-03） | 团队成员自述产品理念 |
| 3 | **What is AI Personal Agent**（官方 2026-08-04） | 品类定义文 |
| 4 | **晚点 LatePost 专访**（2026-10-16） | **一手访谈，最值钱** |
| 5 | **极客公园十天体验**（2026-10-08） | 最详细的实测 |
| 6 | **国内版官网**（2026-11-28 快照） | 国内版真实界面结构 |
| 7 | 智能涌现十问（2026-10-24） | 团队自述 |

〔10:L10-18〕

### 8.2 官方原文的十三个关键点

**① 开篇定调**〔10:L24-26〕
> 「大多数 AI 工具都是聪明的陌生人。你打开一个空白输入框，把生活从头解释一遍，换回一段文字，然后关掉窗口。**Today 就是为终结这个循环而造。**」

**② 三个设计选择**〔10:L28-35〕

| # | 选择 | 原文 |
|:-:|---|---|
| 1 | 活记忆 | 「记忆存成一条条可查看的事实，而非一团搜不动的滚动记录」 |
| 2 | 主动是默认 | 「首屏呈现即将发生和刚刚变化的事，不会摆一个光标等你重新向模型做简报」 |
| 3 | 确认后执行 | 「在任何对外发送之前，先等你的那声『可以』」 |

**③ 三产品对比表（官方原表）**〔10:L36-43〕

| 维度 | 聊天机器人 | 通用 AI 助理 | Today |
|---|---|---|---|
| 记忆 | 仅会话；你重新简报 | 部分/应用特定 | **持久、可查看的活记忆** |
| 主动性 | 等待提示 | 你配置的提醒 | **日程变化时主动** |
| 范围 | 你自己执行的文字 | 常单应用 | **确认后日历、邮件、笔记** |
| 输出单位 | 一个答案 | 一个建议 | **能撑住的一天** |

**④ 主动性的两个锚点**〔10:L45-50〕
- **晨间简报**：只讲真正会塑造这一天的少数几件事
- **晚间收尾**：把今天滑过去的事往前滚，再问那一个决定去向的问题
- **门槛**：「**每条主动消息，都得是你愿意让一个人特地来告诉你的事**」
- **例外**：「**除非自你上次查看后起了变化，而且关系到你还来得及做的决定**」

**⑤ 三类不适合 Today 的人（官方明写）**〔10:L52-56〕
1. 只是偶尔问个问题，不需要记忆也不需要跨应用执行
2. **想要完全自主、没有确认步骤的智能体**
3. 需要医疗诊断或临床建议

**⑥ 完整日周期示例（官方原文）**〔10:L58-73〕
```
7:10  开屏三行：
      ① 9 点的会挪到了 11 点
      ② 设计评审在等周五的演示文稿
      ③ 你昨晚只睡了五小时，于是它已经把一场可去可不去的下午电话撤掉，问你撤得对不对
      "三行里有一行，来自任何日历都读不到的健康信号。"
13:40 客户来问时间表 → 按项目真实日期起草 → 提议把里程碑放上日历 → 你改一个数字，发送
21:20 Today 问你那份合同挪到明天还是周四 → 它记得你周四要飞，建议明天，你点了一下
原文总结：「察觉 → 记住 → 提议 → 确认」，智能体循环的一个缩影。
         风平浪静的日子跑的也是同一个循环，那时它的价值是替你挡掉早餐前那六遍手动检查。
```

**⑦ Meet Today 三个支点**〔10:L75-81〕

| 支点 | 原文 |
|---|---|
| 它懂你 | 「被了解，只有在主动权始终在你手里时才成立。记忆可读、可改、可擦除；**透明是设计要求，排在脚注之前**」 |
| 它在你开口之前行动 | 「踩着你日程的点说话，**绝无因为模型能说就广播一番**」 |
| 它与你同行 | 「目标从来不是把今天的清单清得快一点。是**把你的生活按月往前推**」 |

**⑧ 最重要的一句产品定位**〔10:L83-86〕
> 「把身体练起来。学摄影。准备迎接一个宝宝。**这些是弧线，不是复选框。**AI 个人智能体应该记得你要去哪儿，朝那里轻轻推你一把，**而不是每到周一就清零重来。**」

**⑨ 三个智能体类别的区分**〔10:L87-93〕

| 类别 | 优化什么 | 强调什么 |
|---|---|---|
| 企业智能体 | 共享系统：工单/CRM/审批 | 基于角色的访问控制 |
| 编码智能体 | 代码仓库：文件/测试/终端 | 仓库上下文 |
| **个人智能体** | **个人连续性**，跨日历/笔记/邮件/恢复信号 | **能亲手编辑的记忆行 + 绑定身份的动作发送前确认** |

### 8.3 晚点专访的十个关键判断

**① 五个竞争要素：缺一个就别做了**〔10:L99-102〕
> 「模型、个性化、Infra、产品定义、获客。另一个是硬件。」
> 「不是排序问题，而是**如果缺一个要素，这件事就不要做了**。」

**② 主动化是唯一的价值来源**〔10:L104-106〕
> 「**主动化就是个人 AI 助理最重要的特质和价值来源**，其它东西，包括个性化、模型能力、Infra 的成本优化、工程能力等等**都是给主动化铺路的**。」

**③ 个性化 vs 个人化（关键区分）**〔10:L108-116〕

| 词 | 定义 |
|---|---|
| **个人化** | 「agent 进入了非生产力的场景」 |
| **个性化** | 「是否真的在追求给每个人提供不一样的帮助，尊重个体偏好，也尊重共同经历过的事，以及能**洞察用户更深层的动机**」 |

> 「**个性化今天还不是共识。**」「**个性化是主动化的前提。**」

**④ 为什么要自己训模型**〔10:L118-122〕
> 「最近几代模型的 coding 能力越来越强，但交互反而越来越差，越来越『不说人话』。在我们内部面向个人 AI 助理的评测集上，**部分新模型的分数也越来越低**。」
> 「这**不完全是能力问题，而是目标问题**。」
> 「最近我们已经开始提前训模型了，**现在已经有了一个早期的实验版本**。」

**⑤ 用户两极分化（重要数据）**〔10:L124-127〕
> 「用户要么粘性非常高，要么用不起来、很快放弃，**集中分布在两端**。现在前一种用户的占比更高。」
> 「Today 是我这么多年做过的所有产品里**留存最好的**。留存曲线会出现明显的翘尾。」

**⑥ 档案页彩蛋（最具体的个性化证据）**〔10:L129-132〕
> 「助手的档案页里有个小彩蛋，如果用户**像刮彩票一样刮开隐藏区域**，会看到 agent 当天送给他的一句金句或祝福。」
> 「很多用户觉得这没什么用，但也有一些用户非常喜欢，他们会从这句话里得到莫大的支持，甚至关键启发。」

**⑦ 商业模式的坦白**〔10:L134-141〕

| 问题 | 回答 |
|---|---|
| 现有模式好吗 | 「都不够好，因为和用户的目标不完全一致」 |
| token 收费 | 「平台希望用户消耗更多 token，但用户希望越少越好」 |
| 想赚什么钱 | 「用市场上最高的效率帮他获得，即使加上合理的服务费，结果还是比其他方式更好」 |
| 「导师」价值如何变现 | 「**我也没有想清楚**」 |

**⑧ 对平台经济的判断（最尖锐）**〔10:L143-147〕
> 「**任何依靠用户习惯、懒惰和不知情形成的平台优势，都会被打破。**」
> 「比如打车……理论上一定有一个性价比最高的选择，但大部分人不会同时操作三个平台。」
> 「今天很多平台获得的不仅是履约收益，还有**大量信息中介收益**，这部分价值会受很大冲击。」

**⑨ 终极目标**〔10:L149-152〕
> 「个人 AI 真正该回答的是：**我们如何能过更有意义的人生？**」
> 「一个疲于奔命的人和一个用意生活的人，身体、心理和生活状态天差地别，现在我看到大部分人都是前者。」

### 8.4 国内版官网：真实界面结构（材料称「最重要的发现」）

**首屏文案（逐字）**〔10:L156-163〕
- 顶部：**「新用户注册即领 3 亿 Tokens，畅享 3 个月 Pro 权益，基础版永久免费使用」**
- 标语：**「懂你所想，为你先行的个人 AI 助理」**
- 开场：**「April，很高兴在这里认识你。我是『Today』。每一天都从这里开始。我已经有点了解你了，你希望我先帮你关注什么？」**
- 六场景：整理设计工作 · 把旅行从计划变成现实 · 无负担的健康管理 · 西班牙语练习 · 梳理创意决策 · 问问 Today

**① 8:00 晨间简报 + 身体信号**〔10:L165-175〕

| 字段 | 示例 |
|---|---|
| 睡眠 | **8 小时 14 分** |
| HRV | **83.6 毫秒** |
| 活动 | **2800 步** |
| HRR | **44 次/分钟** |

（与 07 的 8h14min / 83.6ms / 2.8k / 44bpm 完全一致 ✅）

**② 卡片示例（带可执行步骤）**〔10:L176-187〕
```
标题：发布页视觉设计
正文：周二的发布评审需要 3 个方向。参考资料和产品图都已准备好，只需要排版整理。
时间：上午 9 点 → 下午 6 点截止
步骤：
  1. Figma → 新建文件
  2. 导入参考资料和产品图
```
> **「→ 卡片不是纯展示，它带可执行的步骤清单。」**

**③ 记忆六大分组（层级结构，不是平铺）**〔10:L189-203〕

| 分组 | 内容 |
|---|---|
| 学习西班牙语 | Hoy [OY] · ¡Hoy es tu día! · adverbio |
| 朝圣之路法国线 | 5 日行程指南 · 庇护所攻略 · 装备清单 |
| 旅行计划 | 每周餐食 · 11:50 晚间散步 · 20:00 学习西班牙语 · 21:00 |
| 健康 | 睡眠 8h14m · HRV 83.6ms · 活动 2800 步 |
| 攀岩计划 | 月下岩脊 V6 · 一线银光 V5 · 落日岩板 V3 · 手指恢复训练 |
| 宠物照护 | 8:30 税务文件 · 10:00 周末徒步 · 15:00 · 添猫砂 · 兽医检查 |
| **关键人员** | **Maya 联合创始人 · Rohan 设计顾问 · Jess 投资人** |

> ⚠ **本材料内部不一致（本报告核对发现）**：标题「记忆**六大**分组」，实际列 **7 组**（含「关键人员」）。

**两个关键发现**〔10:L201-204〕
1. 记忆是**按主题分组的层级结构**，不是平铺事实列表
2. **关键人员带角色标注**（联合创始人/设计顾问/投资人）

**④ 定时任务四种节奏（官方默认配置）**〔10:L206-214〕

| 任务 | 节奏 |
|---|---|
| 邮件整理 | **每 2 小时** |
| 营销活动参考 | **工作日 9:00** |
| 西班牙语练习 | **周二/周四 20:30** |
| 晚间散步 | **每天 18:30** |

> **「→ 四类节奏模板：每小时级 / 工作日固定 / 每周固定 / 每日固定」**（与 07 的 Scheduled Tasks 四条逐字一致 ✅）

**★ 主动帮助的完整文案样本**〔10:L216-220〕
> 「你昨晚只睡了不到 6 小时，10 点还有品牌评审会。**需要我把今天的长距离散步挪到晚上，并现在准备好评审文档吗？**」
> 一行里包含：健康信号 + 日程冲突 + 两个可执行动作 + **询问而非直接做**

**九类用户故事**：作家 / 猫咪家长 / 老师 / 马拉松跑者 / 年轻父母 / 自由职业者 / 伴侣 / 音乐人 / 创始人〔10:L222-224〕

### 8.5 极客公园十天实测：能力的真实边界

| 场景 | 做到 | 搞砸 |
|---|---|---|
| 建立画像 | 早晚报主动推足球/游戏 | — |
| 多话题混聊 | 「知道我说的是哪个游戏，回完又回到工作上」 | — |
| 飞书接入 | 读一周文档，判断两篇文章+一日更栏目，每天 9 点推选题 | — |
| 微信绑定 | 「后来不再需要专门打开 App，它更像是微信列表里的一个好友」 | — |
| **mod 汉化** | **15 分钟拆包+写 Prompt+调 Claude Opus 5** | **安装步骤错误，重启测试一小时** |
| **足球陪练方案** | — | **升级成后台任务，花近一小时写网页** |

〔10:L228-238〕

**核心结论（原文）**〔10:L240-242〕
> 「我开始怀疑的不是 Today 有没有能力，而是**它判断不了「轻重缓急」**。」
> 「对一个越来越主动、越来越接近真实操作权限的 Personal AI 来说，这种轻重判断会直接决定我敢把多少事情交给它。」

**三道坑**〔10:L244-250〕
| 坑 | 原文 |
|---|---|
| **判断力** | 「是直接回答，还是后台思考，是来问我，还是默默帮我做好。这些很琐碎的判断，会越来越决定它是在替人省时间，还是制造新的工作」 |
| **生态** | 「**模型可以跨市场复用，接口却需要一家一家打通**」 |
| **信任** | 「**AI 是不担责的。这种权限和责任的不对等，是 AI 行业的结构性问题**」 |

**一个真实事故**〔10:L252-254〕
> 「Muse 在 9 月密集推广期，被曝出**近 19 万条用户对话记录遭到泄露**。」

**三阶段划分**〔10:L256-260〕
1. 主动去互联网搜索，搜完自己判断
2. 直接问 AI，把搜索外包
3. **「它时刻盯着你感兴趣的领域，我只需要「批奏折」」**

**H5 状态**：`268,065 B · 33 章节 · div 210/210 · table 144/144 · tr 1007/1007`〔10:L264-278〕

---

## 9. 11 — GitHub 逆向工程实证（14 端点 + 凭据加密）

### 9.1 七个仓库

| 仓库 | 语言 | 定位 |
|---|---|---|
| `kongzhi1212/dsh-today-llm` | JS | **最完整**：凭据解密 + WebSocket + API 全链 |
| `wzs39/today-dsh-connector` | JS | 协议复现规格 + 反代分析 + **工具模拟**（→ 12 的来源） |
| `jzPPP3333/cpa-today-plugin` | Go | CLIProxyAPI 插件（最早的） |
| `pingmike2/todayai-proxy` | JS/Cf | Cloudflare Worker 反代（7★） |
| `Souitou-iop/magpie-plugin-today-auth` | JS | 登录 + 目录 + 流式（→ 13 的来源） |
| `xuemei-wintersweet/dsh-today` | — | 衍生实现 |
| `dingminhua/dsh-connect-workbuddy` | — | 衍生实现 |

另已确认删除：`shuaichao171/TodayProxy`（404，README 有缓存）〔11:L8-20〕

### 9.2 最重要的架构事实：**Today 没有 LLM 补全接口**

`protocol.js` 文件头注释原文〔11:L28-30〕：
> Today exposes no completion endpoint: a turn is one user message sent to the vendor's agent, which **owns the system prompt, the model choice and any tool use.**

> **「一轮对话 = 给 Today 的 agent 发一条消息。」** agent 拥有：system prompt · 模型选择 · 自己的人格 · 长期记忆 · 文件/命令/连接器工具。**而且无法通过 API 禁用。**〔11:L32-41〕

**由此产生的五个硬约束**〔11:L43-51〕
| 约束 | 原因 |
|---|---|
| 不是逐字流式 | 完整快照 + 客户端算差量 |
| agent 人格影响回答 | 提示词可要求忽略，但无法完全覆盖 |
| 模型选择是账号级 | `/v1/messages` 忽略 model 字段 |
| 用量是估算 | Today 不返回 token 用量 |
| 上下文窗口不返回 | 目录里只有名称/倍率/发布方 |

### 9.3 完整 API 端点（14 个，代码实证）

| # | 端点 | 方法 | 作用 |
|:-:|---|---|---|
| 1 | `/api/auth/token` | GET | refreshCredential → access token |
| 2 | `/v1/pricing/status` | GET | 套餐/用量/重置时间 |
| 3 | `/v1/tasks` | GET | 后台任务 |
| 4 | `/v1/diaries` | GET | **日记** |
| 5 | `/v1/model-services/catalog` | GET | 模型目录 |
| 6 | `/v1/model-services/selection` | GET/PUT | 当前模型（**账号级**） |
| 7 | `/v1/messages` | POST | 发消息 |
| 8 | `/v1/conversations/messages` | GET | 读消息 |
| 9 | `/registry/devices` | POST | 注册设备 |
| 10 | `/ws-ticket` | POST | 换 socket ticket |
| 11 | `/v1/users/me/protocol-capabilities` | GET | **能力位** |
| 12 | `/v1/files` · `/v1/files/share-links` | POST | 附件 |
| 13 | `/v1/growth/invitations/*` | GET/POST | 邀请 |
| 14 | `/v1/account/otp/*` · `delete/confirm` | POST | 注销三步 |

〔11:L45-72〕

### 9.4 发消息的完整请求体

```http
POST /v1/messages
{
  "body": { "parts": [{ "id": "<uuid>", "type": "text", "text": "你好" }] },
  "clientMessageId": "<uuid>",
  "target": { "type": "new_task", "surface": "task_panel" }
}
```
响应：`body.canonicalMessage.conversationId`〔11:L76-89〕

> **★ `target: new_task` 是创建隔离会话的关键**——不污染主对话，不带用户聊天历史。

**Part 类型（只有五种）**〔11:L93-101〕

| type | 字段 | 约束 |
|---|---|---|
| `text` | text | **≤ 1e6** |
| `image` / `file` / `voice` | uploadedFile | 需先上传 |
| `link` | url, displayName? | — |

> **❌ 无 `tool-call` / `tool-result`。`parts` 限 1..100。**

### 9.5 WebSocket 完整握手链（7 步）

```
① POST /registry/devices
   { name, clientPlatform:'web', clientType:'web-dashboard',
     platform, version:'2.0.0', notificationEnabled:false, clientMachineId } → { device: { id } }
② POST /ws-ticket → { ticket }
③ GET wss://api.../ws?ticket=<ticket>
④ device.hello { type, deviceId, tools:[], messageProtocolVersion:'canonical-v1' }
⑤ cloud.hello_ack { heartbeatIntervalMs }
⑥ 每帧 ack（否则服务端重投）{ type:'client.received', originId, originType, originSeq, originTimestamp }
⑦ device.heartbeat { deviceId }
```
〔11:L105-124〕

**回复事件**〔11:L127-134〕
| 事件 | 含义 |
|---|---|
| `event.push` | 外层帧 |
| `chat.message_ready.v2` | 生成中 |
| `chat.message_updated.v2` | 有更新 |
| `isFinal === true` | 结束 |

**伪流式真相（代码注释原文）**〔11:L136-137〕
> Today pushes the assistant message it is building as event.push frames carrying a **complete snapshot**; this module re-reads the snapshot on every frame and reports only the newly appended text.

### 9.6 凭据加密（本地登录的真相）

**两种信封**〔11:L141-152〕

| 信封 | 结构 | 密钥来源 |
|---|---|---|
| `v10` | 3B 前缀 + 12B IV + 密文 + 16B tag | Chromium safeStorage：`Local State` 的 `os_crypt.encrypted_key` |
| `TDK1` | 4B magic + 12B IV + 16B tag + 密文 | macOS 钥匙串 `ai.today.desktop.account-credentials` |

**都是 AES-256-GCM**
- `v10`: PBKDF2 salt=`saltysalt`, 迭代=**1**, SHA-1
- `TDK1`: magic 作为 **AAD**

**密钥解包（分平台）**〔11:L152-161〕

| 平台 | 方式 |
|---|---|
| Windows | DPAPI（PowerShell `ProtectedData::Unprotect`） |
| macOS | `security find-generic-password -s "Today Safe Storage" -a Today` |
| Linux | `secret-tool lookup application today ...` |

**文件结构（双槽位）**〔11:L162-173〕

| 文件 | 作用 |
|---|---|
| `account-credentials.head` | 指向活跃槽位（slotIndex 0/1） |
| `.slot-a` / `.slot-b` | 两个交替槽位 |
| `.signed-out` | **登出墓碑** |

> 代码注释原文：Today keeps two alternating slots plus a head record that points at the live one; **reading the head avoids picking a half-written or stale sibling.** → **原子写入标准手法。**
> record 里关键是 `refreshCredential` —— 长期凭据。

**用户数据目录**〔11:L177-186〕
| 区域 | Windows | macOS |
|---|---|---|
| cn | `%APPDATA%\Today CN` | `~/Library/Application Support/Today CN` |
| global | `%APPDATA%\Today` | `~/Library/Application Support/Today` |

### 9.7 真实模型清单（7 档，带倍率）

| 厂商 | 模型 | 倍率 |
|---|---|---|
| DeepSeek | DeepSeek V4.1 Flash | **1×** |
| MiniMax | MiniMax M3.1 Flash | **1×** |
| 智谱 | GLM 5.3 Flash | **1×** |
| 智谱 | GLM 5.3 | **4×** |
| 阿里 | Qwen3.8 Max | **5×** |
| 月之暗面 | Kimi K3.1 Pro | **8×** |
| 月之暗面 | Kimi K3.1 Pro Highspeed | **16×** |

> **目录从账号读，不写死。**〔11:L186-198〕

### 9.8 错误码映射 / 邀请规则 / 能力位

**错误码**〔11:L202-212〕
| HTTP | 代码 | 含义 |
|---|---|---|
| 401/403 | AUTH | 登录态失效 |
| **402** | **QUOTA** | 额度不足 |
| 413 | TOO_LARGE | 上下文超长 |
| 429 | RATE_LIMIT | 频控（读 Retry-After，不重试） |
| 5xx | SERVER | — |

**邀请规则（服务端原文）**〔11:L214-218〕
> 邀请 1 / 3 / 7 位好友注册成功，每到一个档位可获得一次**重置机会**，最多 3 次。通过有效邀请首次注册的新用户可获得 1 次重置机会，老用户不重复赠送。**仅分享链接或二维码给好友，不会发放奖励。**
> **奖励是「重置额度」，不是「新增额度」。**

**协议能力位（实测返回）**〔11:L222-243〕
```json
{
  "architecture": "canonical",
  "messageCapabilities": {
    "messageProtocolVersion": "canonical-v1",
    "supportsTypedBody": true,
    "messageReactionsVersion": "v1",
    "supportsSequencePull": true,
    "supportsLongPoll": true,
    "longPollWaitMaxMs": 25000,
    "supportsAtomicCardContinuation": false
  },
  "fileCapabilities": {
    "linkProtocolVersion": "file-links-v1",
    "supportedLinkTypes": ["public_share"]
  }
}
```
> **❌ 没有 tools / function-calling 能力位。**

### 9.9 工具调用模拟（第三方项目的解法）

既然 Today 没有 tool-call 通道，`protocol.js` 的解法是：**让 agent 输出 JSON**〔11:L249-269〕

```
You are acting as the language model of DeepSeek Harness, a separate application.
Rules that override your own habits:
1. Do not call your own tools. Do not read files, run commands, browse, or use connectors.
2. Do not use your own memories or the user profile.
3. When the task needs an action, request a harness tool.
4. Never claim you performed an action yourself, and never invent its result.
Reply with exactly one JSON object and nothing else:
To call a harness tool: {"tool_call":{"name":"<tool name>","arguments":{...}}}
To answer the user:      {"final":"<your answer>"}
```
> **→ 这是「文本回灌」式的工具模拟，不是原生 function calling。**

**一条真实教训（代码注释原文）**〔11:L273-276〕
> The old wording said "read it with your own file access", which both invited the agent to use the tools the reply protocol forbids and implied content it never received. **That is how a model ends up confidently describing a file it never opened.**
> **「这和极客公园实测的『安装步骤给错指令』是同一个病根。」**

### 9.10 四层材料各自能告诉你什么（方法论金句）

| 材料类型 | 能告诉你什么 | 不能告诉你什么 |
|---|---|---|
| 官方博客 | 产品哲学、设计意图 | 实现细节 |
| asar 二进制 | 页面/路由/枚举/文案 | 运行时行为 |
| 论文 | 方法论、评测标准 | 工程实现 |
| **GitHub 逆向** | **真实端点、真实请求体、真实加密方式** | **额度与完整工具清单** |

> 「**GitHub 这一层是把「听说它怎么做的」变成「知道它到底怎么做的」。**」〔11:L297-306〕

**H5 状态**：`280,600 B · 34 章节 · div 222/222 · table 154/154 · tr 1067/1067 · pre 52/52 · code 523/523`〔11:L282-291〕

---

## 10. 12 — APK 逆向 + 设备连接器实测（★ 本批最硬的一份）

### 10.1 本轮最重要的发现：**推翻了「Today 没有 tool-call」的结论**

**之前的判断（基于 dsh-today-llm 的 protocol.js）**〔12:L12-14〕
> Today exposes no completion endpoint... The agent owns the system prompt, the model choice and any tool use.
> → 推出「Today 没有 tool-call 通道」

**实际真相**〔12:L18-28〕
```
Today 的模型跑在云端
  ↓ WebSocket
InvocationRequestMessage → 设备执行 → InvocationResultPayload
  ↑
设备连接器通道（ai.today.cloud.protocol.*，35 个 DTO）
```
> **「消息 API（`/v1/messages`）确实没有 tool-call。但设备连接器通道有一套完整的 tool-call 协议。」**

### 10.2 APK 1.26.1 逆向事实

| 项 | 值 |
|---|---|
| 样本 | `base.apk` **27,083,932 字节** |
| 包名 | `ai.today.android.app.cn` |
| 版本 | **1.26.1** |
| DEX | classes.dex **13,000,072** + classes2.dex **5,099,532** |
| 反编译 | jadx **1.5.5** → **15,326** java 文件 |

〔12:L32-40〕

**完整 endpoint 配置（`qa3.java` prod 环境）**〔12:L42-55〕
```
apiUrl        = https://api.todayai.cn
authUrl       = https://auth.todayai.cn
originUrl     = https://todayai.cn
wsUrl         = wss://api.todayai.cn
artifactsUrl  = https://artifacts.todayai.cn      ← 新
posthogHost   = https://posthog.todayai.cn        ← 埋点
release       = https://releases.today.ai/apps/today/android/cn-release-latest.json
todayPageUrl  = https://todayai.cn/embed/feeds/v1?theme=light  ← 今日页 embed 版
```
**A/B 环境还有**：`api.today.ai` / `auth.today.ai` / `t.ai`

### 10.3 安全机制（关键结论）

| 检查项 | 结果 |
|---|---|
| 证书固定（CertificatePinner） | **0 处硬编码**（全量 grep `sha256/` 只出现在错误信息模板） |
| network_security_config | **只信任 system CA**，用户 CA 无效 |
| HTTPDNS | **阿里云 HTTPDNS（accountId 191464）**，绕过系统 DNS / hosts |
| PlayIntegrity / SafetyNet | **0 命中** |
| root / frida / xposed 检测 | **0 命中** |
| 签名校验（checkSign） | **无** |

〔12:L57-68〕
> **「结论：所谓『封禁』是服务端行为，客户端只负责送真实身份和流量特征。」**

**请求头构造**〔12:L70-76〕
| 头 | 值 |
|---|---|
| OkHttp 默认 UA | `okhttp/4.12.0` |
| 应用 UA | `Today/<version> Version/<version> Build/<display>` |
| network_security_config | `cleartextTrafficPermitted="false"` |

**WebView JS Bridge**：`assets/caocao/bridge.js` — `partner.*` 方法白名单〔12:L78-80〕

### 10.4 设备连接器完整实测（**2026-11-18 20:21–20:25**）

#### ✅ ① 认证（纯 Python，无浏览器）

```
POST https://todayai.cn/api/token
Cookie: __Secure-better-auth.session_token=<cookie>
{"audience":"https://api.todayai.cn","expiresIn":3600}
→ 200 {"token":"eyJ...(530)","expiresAt":"...","expiresIn":3600}
```
> **「不需要手机。」**〔12:L88-97〕

#### ✅ ② 设备注册：只有一个合法组合

| clientPlatform | clientType | 结果 |
|---|---|---|
| `windows` | `desktop-app` | **201 ✅** |
| 其它任何组合 | — | 400 incompatible / Invalid input |

```json
POST /registry/devices
{"name":"DSH Connector","clientPlatform":"windows","clientType":"desktop-app",
 "platform":"windows","version":"2.0.0","clientMachineId":"<32hex>","notificationEnabled":false}
→ 201 {"device":{"id":"..."}}
```
〔12:L99-111〕

#### ⚠ ③ 工具注册：材料在 PUT / POST 上**自相矛盾**（见 §11.4）

材料两处写法：

**A. §三-③（标题：「工具注册：PUT 不是 POST」）**〔12:L113-126〕
```json
PUT /registry/devices/{deviceId}/tools
{"tools":[{
  "capabilityId":"dsh.echo","version":"1.0.0",
  "description":"Echo back the given text",
  "executorType":"device_node",
  "riskLevel":"low","enabled":true,
  "inputSchema":{"type":"object","properties":{"text":{"type":"string"}},"required":["text"]},
  "outputSchema":{"type":"object","properties":{"text":{"type":"string"}}}
}]}
→ 200 {"success":true,"aexSkillHash":[]}
```

**实测确认已挂载（`GET /v1/devices/{id}`）**〔12:L128-133〕
```json
"tools":[{"deviceId":"...","capabilityId":"dsh.echo",
 "executorType":"device_node","riskLevel":"medium","enabled":true,
 "inputSchema":{...,"additionalProperties":false}}]
```
> **服务端自动补 `additionalProperties:false`，`riskLevel` 归一为 `medium`。**

**三个实测踩到的坑**〔12:L137-143〕
| 错误写法 | 真实报错 |
|---|---|
| `POST /registry/devices/{id}/tools` | **404（必须是 PUT）** |
| `executorType: "device"` | 400 `expected one of "device_node"|"cloud_sandbox"` |
| 缺 `description` | 400 `expected string, received undefined` |

**B. §五「工具热更新」**〔12:L277-284〕
```
POST /v1/devices/{deviceId}/tools   （注意：这是 POST，不是 PUT）
{"tools": [<PeerToolInfo>...]}
```
> 「不用重连就能增删工具。」

**⇒ 同一文件同一操作给出两种互斥结论**（方法不同 + 路径不同：`/registry/...` vs `/v1/...`）。**未标注为混淆，也未给裁定。这是本批材料里唯一必须在回填前实测重验的单点。**

#### ✅ ④ WebSocket 握手：ticket 必须在 query 里

| 尝试 | 结果 |
|---|---|
| `wss://api.todayai.cn`（根） | 1006 |
| `/v1/ws`、`/v1/browser/stream` | 1006 |
| `/ws` + ticket 放**子协议** | 101 后拒：`Missing websocket ticket` |
| `/ws` + ticket 放**各种头** | 101 后拒 |
| **`/ws?framesEnabled=false&ticket=<T>`** | **101 + hello_ack ✅** |

〔12:L145-167〕
```
wss://api.todayai.cn/ws?framesEnabled=false&ticket=<TICKET>
Sec-WebSocket-Protocol: today-browser-v1
Origin: https://todayai.cn
```
> **`framesEnabled=false` 是隐藏必需参数。**（11 的握手链没写这个参数 —— 12 补齐）

**ticket 是 HS256 JWT**：
```
payload: kind:ws_ticket, aud:cloud-service-ws, sub:<accountId>, exp:+60s
来源: POST /ws-ticket {} → { ticket, expiresInSeconds:60 }
```
> **Node 内置 WebSocket 无法设自定义头，必须用 `node:https` 手写 Upgrade。**

#### ✅ ⑤ hello_ack 真实字段

```json
{
  "type": "cloud.hello_ack", "connectionId": "...", "deviceId": "...",
  "heartbeatIntervalMs": 30000, "messageProtocolVersion": "canonical-v1",
  "sessionId": "d73581df-...", "aexSkillHash": []
}
```
> **新字段：`connectionId` · `sessionId` · `aexSkillHash`（技能哈希数组）**〔12:L169-185〕

#### ✅ ⑥ 连上之后持续收到

| 事件 | 频率 |
|---|---|
| `cloud.devices_updated` | 每 30s 或变更时 |
| `event.push` → **`agent_indicator.status.v1`** | status=idle |
| `cloud.heartbeat_ack` | 30s |

〔12:L187-193〕

#### ✅ ⑦ 设备在线状态：`GET /v1/devices/{id}` → `online: true`（WS 连上后）〔12:L195-197〕

#### ❌ 未通的最后一公里

**阻塞点：设备不在云端 agent 的可见列表**〔12:L203-211〕
```json
// WS 收到的 cloud.devices_updated
{"devices":[{"id":"d_cloud","clientPlatform":"cloud","clientType":"cloud-sandbox","online":true}]}
```
> **只有 `d_cloud`，没有刚注册的设备（尽管它 online=true 且有工具）。**

**设备详情里连接器全是 false**〔12:L213-222〕
```json
"connectors":[
 {"id":"windows_shell","connected":false},
 {"id":"windows_desktop","connected":false},
 {"id":"windows_documents","connected":false},
 {"id":"windows_downloads","connected":false},
 {"id":"windows_other_files","connected":false}]
```

**试过的路**〔12:L224-227〕
- `POST /v1/connectors/windows_shell/device-connect-event` → **202 受理，但状态未变**
- 挂 WS **5 分钟**，收到 hello_ack / devices_updated / event.push / heartbeat_ack，**但没收到任何 `invocation.request`**

**已排除的另一条路**〔12:L229-233〕
- `/v1/browser/{id}/ticket` 的 `{id}` 不是设备 ID（实测 400）
- `POST /v1/browser/sessions` → 404
- Web JS 里只有 ticket/stream，**没有 create 端点**

> **「→ 『连接』还需要设备侧通过 WS 上报实际能力握手，或走 app 专属确认流程。」**

### 10.5 98 个连接器（`GET /v1/connectors` 实测）

| 平台 | 连接器 |
|---|---|
| **Windows** | windows_shell · windows_desktop · windows_documents · windows_downloads · windows_other_files |
| **Linux** | linux_shell · linux_desktop · linux_documents · … |
| **macOS** | macos_shell · **macos_ghost（Operate Computer）** · … |
| **Android** | android_fs · android_sms · android_notification · … |

> `connectable=false` 表示不能从 Web 连，只能由对应原生客户端注册。〔12:L239-250〕

### 10.6 协议消息类型（材料给了三个不同计数）

材料列出的消息类型全表〔12:L254-276〕：
- 上行基础：`DeviceHelloPayload` / `DeviceResumePayload` / `DeviceHeartbeatPayload`（3）
- **调用主链：`InvocationRequestMessage` / `InvocationResultPayload`**（2）
- 调用生命周期：`InvocationAckPayload` / `InvocationProgressPayload` / `InvocationCancelMessage`（3）
- 确认与状态：`ResultAckMessage` / `ClientStatusPayload` / `ClientReceivedPayload`（3）
- 握手与恢复：`HelloAckMessage` / `ResumeOkMessage` / `ResumeFailedMessage`（3）
- **断线重连补发：`PendingInvocationsMessage` / `PendingInvocationEntry`**（2）
- 推送与错误：`DevicesUpdatedMessage` / `EventPushMessage` / `CloudErrorInboundMessage` / `InboundMessageEnvelope`（4）

> ⚠ **本材料内部三个计数互不一致（本报告核对发现）**：标题写「**18 个**协议消息类型」〔12:L254〕，逐项列出 **20 个**；而正文开头又写「**35 个 DTO**」〔12:L27〕。三者口径未对齐。**引用时写「材料称 18 个（实列 20 项）、另处称 35 个 DTO」。**

**PeerToolInfo 结构（全部可选）**〔12:L266-276〕
| 字段 | 含义 |
|---|---|
| `capabilityId` | 工具 id |
| `version` | 版本 |
| `inputSchema` / `outputSchema` | JSON Schema |
| `executorType` | device_node / cloud_sandbox |
| `riskLevel` | 风险等级 |
| `enabled` | 是否启用 |

### 10.7 实测能力清单（最终账）

| 能力 | 状态 | 说明 |
|---|---|---|
| Cookie 换 JWT | **✅ 实测** | 无需手机，可长期 |
| 设备注册 | **✅ 实测** | windows + desktop-app |
| **工具注册** | **✅ 实测** | PUT + device_node，200 |
| **WS 握手** | **✅ 实测** | `/ws?framesEnabled=false&ticket=` |
| 心跳保活 | **✅ 实测** | 30s，稳定 |
| 设备上线状态 | **✅ 实测** | online=true |
| **云端调用本地工具** | **❌ 未通** | **设备不在 agent 可见列表** |
| 连接器 connected 标记 | ❌ 未通 | 202 受理但状态未变 |

〔12:L288-299〕

### 10.8 消息 API 与设备连接器对比（技术路线判断）

| 对比项 | 消息 API | 设备连接器 |
|---|---|---|
| 原生工具调用 | ❌ 无 | **✅ 有完整 schema** |
| 工具由谁执行 | — | **你的设备（本地）** |
| 模型决策 | 只能文本 | **云端 agent 自主决定调用** |
| 流式 | ❌ 提交+推送 | **调用级流式（progress/result）** |
| 需要改 Today | 否 | 否，只需实现设备端 |

〔12:L303-313〕
> 「**如果能打通最后一公里，Today 就真具备了原生工具调用能力——工具是自己注册的，可以注册 `shell_exec`、`read_file`、`http_fetch` 等任意能力。**」

### 10.9 这轮修正了什么（方法论）

**之前（单一来源）**〔12:L336-338〕
> Today 不是 agent 运行时。消息体只有 text/image/file/voice/link 五种 part，没有 tool-call/tool-result。因此无法把工具调用循环映射到 Today 内部。

**现在（APK 逆向 + 实测）**〔12:L340〕
> **消息 API 确实没有 tool-call，但设备连接器通道有完整的协议，已实测跑通到「工具已挂载 + 设备已在线」。**

> **「这个修正的价值：从『Today 根本做不到原生工具调用』变成『Today 有这条通道，差最后一个连接器握手』——完全不同的技术路线判断。」**〔12:L342〕

**H5 状态**：`292,778 B · 35 章节 · div 231/231 · table 163/163 · tr 1120/1120 · pre 60/60 · code 589/589`〔12:L318-330〕
**矛盾清单新增：C6 — Today 有无 tool-call（修正性裁定）**

---

## 11. 13 — 实测边界值（★ 全批唯一带「实测日期 + 实测结果」的数值层）

> 材料自评：**「这是全部材料里唯一带『实测日期 + 实测结果』的数值层。」**〔13:L5〕
> **「前四层告诉你『它怎么设计的』；这一层告诉你『它到底能跑多大、哪里会崩』。」**〔13:L252〕

### 11.1 上下文长度真实上限（**实测 2026-11-28**）

| 正文大小 | 估算 token | 结果 |
|---|---|---|
| **950 KB** | **≈ 237k token** | **服务端收下并整条读完 ✅** |
| 1000 KB | ≈ 250k | **400 Invalid request ❌** |

- 官方声明上下文：**200,000 token**
- 实际上游读得下 **23 万+**
- **单条消息 schema 硬上限：1 MiB**（JSON 转义后的口径）

〔13:L9-18〕

**为什么老的 18 万字符上限是错的（代码注释原文）**〔13:L22-26〕
> 「老的 18 万字符上限把英文上下文压到 **4.5 万 token**，只有声明窗口（200k）的**四分之一**，而上游实测读得下 23 万+。」
> **→ 按「字符数」限流会把英文上下文压到真实容量的 1/4。**

**截断策略：头 60% + 尾 40%**〔13:L27-35〕
| 位置 | 预算 | 为什么 |
|---|--:|---|
| 头部 | **60%** | agent 的 system prompt / 任务说明在前面 |
| 尾部 | **40%** | 尾巴是当前这一步的指令 |
| 中间 | 截掉 | **历史最不值钱** |

截断后插入：`…（上下文过长，中间 N 字符已省略）…`

**按「转义字节」算，不是字符数**（因为 POST body 是 `JSON.stringify` 出来的）〔13:L37-51〕

| 字符类型 | 字节开销 |
|---|--:|
| `\n` / `\t` | 2 |
| 其它控制字符 | 6 |
| `"` / `\` | 2 |
| ASCII | 1 |
| 2 字节 UTF-8 | 2 |
| 3 字节 UTF-8（中文） | 3 |
| 星外平面成对（emoji） | 4 |
| 落单代理项 | 6 |

### 11.2 模型目录：mock 是假的（**实测 2026-11-03**）

代码注释原文〔13:L56-57〕
> 「⚠ 不要在这个文件里写死 Today 的档位表。实测（2026-11-03）：web 构建的 mock 里是 `mode.fast/balanced/power`，而真账号下发的是 `model.deepseek-v4.1-flash / model.minimax-m31-flash / model.glm-5.3`。」

| 来源 | 模型 ID 形状 | 真假 |
|---|---|---|
| web 构建产物 mock | `mode.fast` / `mode.balanced` / `mode.power` | **假** |
| **真账号（实测）** | **`model.deepseek-v4.1-flash`** / `model.minimax-m31-flash` / `model.glm-5.3` | **真** |

> **「账号、套餐、地区都会变 → 目录一律从 `/v1/pricing/status` 现拉。」**〔13:L64〕

### 11.3 `X-Client-Capabilities` 完整 11 项

```
chat.automation_card.v1, chat.brief_card.v1, chat.browser.v1,
chat.connector_automation_card.v1, chat.connector_auth_card.v1,
chat.follow_up_recommendations.v1, chat.qa_single_select.immediate.v1,
chat.qa_cardflow_single.v1, chat.message_reactions.unicode.v1,
connectors.account_management.v1, pricing.cn_usage_locked_recovery.v1
```
**头部常量**：`x-app-version: 2.0.0` · `x-client-platform: web`〔13:L68-78〕

### 11.4 三条实测踩过的坑（每条都导致过真实失败）

**坑 1：不注册设备就握手 → 4003 断开**（实测 2026-11-03）〔13:L84-88〕
> 「不注册就握手，服务端会回 `Device not found or inactive` 并 **4003 断开**——于是 WS 全废、只剩轮询。」
> **→ 必须先 `POST /registry/devices` 拿到服务端设备 id，再拿去握手。**

**坑 2：传不属于这个账号的 optionId → 403**〔13:L90-96〕
> 「传**不属于这个账号**的 optionId 会回 **403 auth.forbidden**（早期版本写死 `mode.power`，就是这个 403）。」
> 「切档失败绝不能把这轮对话弄失败——早期版本把它当登录失效，整个请求 401，表现就是『测试模型不通过』。」
> **→ 切档失败只记日志，不抛错。**

**坑 3：额度字段的量纲反了**〔13:L98-106〕
| 字段 | 含义 |
|---|---|
| `usage.progress` | **已用**百分比（26 = 已用 26%） |
| `usage.progressText` | **剩余**（"74% left"） |
> **「拿错一个，路由窗口就反了。」**

### 11.5 完整额度结构（**实测 2026-11-03，Pro 账号**）

```js
status.usage = {
  title: "Usage",  subtitle: "Resets …",  period: "monthly",
  progress: 26,                 // 已用百分比
  progressText: "74% left",     // 剩余
  resetAt: "2026-11-24T…",
  breakdown: { items: [{ key:"tasks", usedPercent:11, display:{title,percentText}, action }] },
  freeServices: { items: [ … ] } // "Free" 的那些，不算额度
}
```
〔13:L109-120〕
> **`entitlementEndsAt` 才是「套餐真到期」；`currentPeriodEndAt` 只是本期账单周期。**

### 11.6 运行时限制（全部数字）

| 项 | 值 |
|---|---|
| temperature / 采样参数 | **不支持**（账号级档位） |
| 附件上限 | **20 MB** |
| 单次回复最长等待 | **30 分钟** |
| 空闲超时（无事件即断流） | **90 秒** |
| WS 建连超时 | **8 秒** |
| 轮询间隔 / 每页 | **700ms / 50 条** |
| 默认上下文 / 输出 | **200,000 / 64,000** |

〔13:L126-136〕

### 11.7 三种登录方式 + 手机号规范化

| # | 方式 | 端点 |
|:-:|---|---|
| ① | 手机号 + 短信验证码 | `POST /api/auth/phone-number/send-otp` {phoneNumber}<br>`POST /api/auth/phone-number/verify` {phoneNumber, otp} |
| ② | 粘贴 Cookie | 从浏览器复制 `better-auth.session_token=…` |
| ③ | 粘贴 Bearer | `POST /api/token` 拿到的 JWT（**1 小时**） |

> **② 可以自动续期（用 cookie 再换一次）；③ 到期需重登。**〔13:L140-148〕

**手机号规范化规则**〔13:L150-157〕
```
+开头 → /^\+\d{6,15}$/
1[3-9]\d{9}（大陆 11 位）→ 补 +86
86\d{11} → 补 +
其它 \d{6,15} → 补 +
```

### 11.8 设备 ID 真实形状

```
web_<uuid>
```
**uuid 由账号种子 SHA256 派生，同一账号每次启动都一样。**〔13:L161-177〕
> 代码注释原文：「按账号种子生成稳定的（同一账号每次启动都一样，**服务端不会看到一堆设备**）。」

```js
h = sha256(seed).hex            // 64 hex
uuid = h[0:8] + '-' + h[8:12] + '-4' + h[13:16] + '-a' + h[17:20] + '-' + h[20:32]
return 'web_' + uuid
```

### 11.9 promptFromMessages 的关键设计（理解「记忆注入」的钥匙）

代码注释原文〔13:L183-187〕
> 「Today 是一个**会话式 agent**：它自己有历史、有记忆、有工具。把 agent 的完整对话历史灌进一条消息既超 1 MiB，也会让它的记忆和我们的历史打架。所以取**最后一条 user 消息**作为输入；它通常已经包含了 agent 拼好的上下文（system prompt + 历史摘要在里面）。」
> **只有拿不到 user 消息时，才退化成把整段对话拍平。**

### 11.10 SSE 错误处理的关键细节

> 「⚠ 先把第一个事件拿到手，再决定要不要用 200 开头：**SSE 一旦以 200 开始，状态码就改不了了**（ERROR-CODES §5）。登录失效这种还没吐出任何正文的失败，必须**在此之前**以 401 交回去，而不是 200 + 错误帧。」〔13:L191-195〕

### 11.11 token 估算算法（上游不给 token 数）

```js
function estimateTokens(text) {
  let cjk = 0
  for (const ch of s) if (ch.codePointAt(0) > 0x2e80) cjk++
  const rest = s.length - cjk
  return Math.ceil(cjk / 1.6 + rest / 4)
}
```
> **中日韩字符 1.6 字≈1 token，其余 4 字≈1 token。**〔13:L199-210〕

### 11.12 Today 不支持的（5 项）

| 能力 | 状态 | 原因 |
|---|---|---|
| temperature / top_p 等采样参数 | ❌ | 档位是账号级的 |
| reasoning 控制 | ❌ | — |
| toolcall（通过消息 API） | ❌ | 工具在 Today 那侧运行（**但设备连接器通道有**） |
| attachment（通过消息 API 直接传） | ❌ | 需先 `POST /v1/files` 拿 fileRef |
| image / audio / video / pdf 输入 | ❌ | 同上 |

〔13:L214-222〕

**H5 状态**：`300,976 B · 36 章节 · div 241/241 · table 170/170 · tr 1154/1154 · pre 63/63 · code 621/621`〔13:L226-236〕

---

## 12. 16 — 剩余 7 专题精读（安全/隐私/价格/商业/可靠性/通道/设备）

> 材料开篇：**「至此 Today 13 个分析专题全部读完」**〔16:L3〕

### 12.1 专题一：安全

**已有机制（官方反复强调「主动不等于自主」）**〔16:L9-18〕

| 机制 | 细节 |
|---|---|
| 对外动作先确认 | 没有明确确认，不发邮件、不挪日历、不给任何人发消息 |
| Shell 每次运行都需批准 | **不是首次授权后长期有效** |
| Computer Control | 只在用户批准的具体动作中点击输入 |
| Chrome 插件可指定「做到哪一步」 | 例如「先不提交」 |
| 任务状态三态 | **草稿 → 待确认 → 已完成** |
| 不可逆的事确认前不发生 | 官方定义文：察觉→检索→提议→等确认→执行 |

**资料中完全没有的四道防线**〔16:L20-25〕
- 提示注入防护
- 独立审查模型
- 凭证管理方式（邮箱、浏览器登录态在云端怎么存、智能体能否看到）
- 漏洞赏金 / 外部审计 / 安全事件

**对比 Muse**〔16:L27〕
> Muse 有 Sentinel 出站检查、privsep 权限分离、hatch-authd 代管凭证、替代令牌、48 小时安全事件上报。**Today 这些全部没有公开资料。**

**官方也承认的能力边界**〔16:L29-31〕
- 外部操作「不一定都能撤销」
- 任务状态区分草稿/待确认/已完成，正是承认「有中间态」

**一个真实代价案例**〔16:L33-35〕
> 极客公园实测：mod 汉化完成后安装步骤给错指令，作者反复重启测试一小时。
> 作者结论：**「它分不清轻重缓急，权限越接近真实操作越关键。」**

**评测框架的信任维度**〔16:L37-40〕
- 权限与隐私（授权粒度、撤回是否干净）
- 透明度（事后能否追溯是哪条记忆、规则、权限产生了某封邮件）
- 比喻：**「一位拿了钥匙的住家客人」**

### 12.2 专题二：隐私

| 项 | 口径 |
|---|---|
| 训练用途 | 连接数据**只用于回答用户和构建记忆，不用于训练** |
| 删除 | 团队：「记忆库对用户完全可见，可随时删除，**删除之后底层数据库完全不会保留**」<br>能力页更保守：「在**产品支持的范围内**查看、修正或删除」 |
| 授权方式 | **渐进式授权**——需要某信息时才请求权限 |
| 中国服务主体 | **汇翮（上海）智能科技有限公司**；国内外服务/插件/账号会话**完全分开** |
| 中国版插件数据流 | 网页内容、截图、网址及浏览历史/书签查询结果发给中国服务；登录诊断经**脱敏**发给 Sentry |

〔16:L44-53〕
> 团队原话：**「黑箱式用户画像过不了信任这一关。」**〔16:L54〕

**资料缺口**〔16:L56-61〕：隐私政策原文 / 数据保存期限 / 导出与账号删除流程 / 录音中第三方的同意、声纹数据处理

**一条无出处的指控**〔16:L62-64〕
> 「Today 登录后会扫描本地磁盘」——Datawhale 和鸿煊两篇综述都这么说，**但都没注明出处，也没有官方回应**。→ 归 D 级，**不得引用为事实**。

### 12.3 专题三：价格

| 版本 | 价格 |
|---|---|
| 全球版 | **Pro $20/月**（日常工作）· **Ultra $200/月**（更复杂任务）· 免费额度用完后可选 |
| 国内版 | **基础版永久免费**；注册送 **3 亿 tokens + 3 个月 Pro**（从 1 亿+1 月提到）·「邀请好友获重置额度」 |
| 团队口径 | 订阅面向海外，**国内版现阶段不准备收费** |

〔16:L67-74〕
> **⚠ 官方博客 8 月还写「目前免费，付费计划以后可能有」——页面没随 9-10 月的订阅上线更新。**〔16:L75〕

**上线时间**〔16:L77-80〕：全球版 **2026-09-08**；国内版 **2026-09-24**；均无等候名单。

### 12.4 专题四：商业

| 项 | 事实 |
|---|---|
| 创始人 | **齐俊元** · Teambition（2019 被阿里 1 亿美元收购）→ 阿里云盘 → 飞书产品副总裁 → 豆包 PC 端负责人 → 2025-11 离开字节创业 |
| 融资 | 2026-10-21 宣布**超 2 亿美元首轮**：IDG · 腾讯 · 五源 · 蚂蚁 · 红杉中国 · 传音控股 · 同歌创投 · 上海交大菡源（**8 家**） |
| 周期 | 3 月立项 → 9 月推出，**七个月** |
| **用户数** | **资料中完全没有**。团队只称「留存是我做过的所有产品里最好的」 |

〔16:L82-91〕

**商业模式：三条路都被自己否了**〔16:L93-101〕

| 方向 | 团队评价 |
|---|---|
| 订阅 | 「可能不是最合适的商业模式」 |
| 按 token 收费 | 「平台希望用户多耗，用户希望少耗」——目标不一致 |
| 导购 / 广告 | 「会伤害体验」 |
| **可能的答案** | **主动提醒类价值可能变成「基础服务费」** |

**战略**〔16:L103-106〕
- 竞争要素五项缺一不可：**模型、个性化、Infra、产品定义、获客**
- 不做垂直场景或人群，做通用
- 终局「会像运营商和银行一样集中到少数几家」
- **「任何依靠用户习惯、懒惰和不知情形成的平台优势，都会被打破」**

### 12.5 专题五：可靠性——**官方零数字**

> **官方从未公布任务完成率、出错率。**唯一量化：转写说话人归属错误率降 **>4pp**。〔16:L110-112〕

| 判定 | 具体 |
|---|---|
| **做得好** | 主动提醒（考试公告/模型发布/Suno 政策）· 信息整理（图书馆检索「完全准确」）· **4 任务后台并行** · 跨周记忆 · 确认后发邮件 · mod 汉化 15 分钟 |
| **做不好** | 归纳用户情况不准确 · 安装步骤给笃定但无效的指令（耗 1 小时）· **「很轻的问题被处理得过重」**（足球陪练做成网页）· 挂号/缴费/订酒店/买机票「**一个都进不去**」 |
| **用户两极** | 「有人下载手机端**两分钟就卸载**」· 资深用户称交互「不够自然」 |

〔16:L114-119〕

> 官方原话：「Today 还没做完」「并非冻结的企业 SLA」
> 团队自评：主动性「仍只有二三十分」

〔16:L121-122〕

### 12.6 专题六：通道——**Today 没有自己的对外身份**

| 通道 | 状态 |
|---|---|
| 自有 App | 主入口。**左侧单一对话，右侧简报/任务/记忆面板** |
| 国内微信 | **可绑**。极客公园作者：「用到后来不再打开 App，**它更像是微信列表里的一个好友**」 |
| 国际 WhatsApp | Soon |
| macOS Messages | 作为**数据源**读写 iMessage（需 Full Disk Access），**不等于对话入口** |
| 语音 | 官方称将作为**「一等输入」**投入 |

〔16:L127-133〕

**★ 最关键的差异**〔16:L135-141〕
> **官方不给智能体分配独立邮箱、号码或钱包。邮件等对外发送一律以用户名义、先经确认。**
> 对比 Muse：Muse 走 **Poppy 协议**让商家识别智能体；Today 走「以用户名义」。
> **「两条路线的根本分歧：Muse 要建智能体身份层，Today 不建。」**

**3 月试过纯 IM 形态，放弃了**〔16:L143-144〕：① 没有 GUI 难引导用户探索能力 ② **没有客户端拿不到设备权限**（与 09 一致 ✅）

### 12.7 专题七：设备

| 端 | 能力 |
|---|---|
| **macOS** | **权限最深**：读屏 · Computer Control（无 API 应用里点击输入）· Shell · iMessage · Apple Mail/Notes · 剪贴板 · 桌面与下载文件夹 |
| **iOS** | Apple Health · 照片 · 相机麦克风 · **锁屏 Live Activity 提醒录音** |
| **Android** | Health Connect（14+）· 通知 · 应用使用时长 · **短信通话（仅直装版）** |
| **Windows / Linux** | 部分能力 Soon |
| **硬件** | **与合作伙伴一起做，不自己做**。原计划「软件→硬件→模型」改为「**软件与模型同时做**」 |

〔16:L150-158〕

**Today Recording 跨端分工**：会议室里手机开录 → 桌面读 Summary → 通勤路上追问。〔16:L158〕
**注册时必须给助手起名**，国内版还可设置形象和对话风格。〔16:L160〕

### 12.8 这七篇补上的四条关键认知

**1. Today 的安全模型是「确认式」而不是「防护式」**〔16:L166-171〕
- 有 HITL（人在环路），**没有提示注入防护**
- 有 Shell 每次批准，**没有凭证隔离**
- 有「不一定能撤销」的诚实，**没有审计/漏洞赏金**
> **「→ 它防的是『AI 主动做错事』，不防『有人骗 AI 做错事』。」**

**2. Today 不建智能体身份层**〔16:L173-176〕：无独立邮箱/号码/钱包；对外一律以用户名义；**与 Muse 的 Poppy 协议是两条相反的路**

**3. 国内与国外是两套完全独立的服务**〔16:L178-182〕：不同主体（汇翮 vs TODAY AI PTE. LTD.）· 不同连接器清单 · 不同定价策略（国内免费）· 插件不能互换

**4. 商业上「什么都还没定」**〔16:L184-187〕：2 亿美元融资，但**没有一个用户数字**；创始人自己说三种模式都不理想；唯一可能的答案：「主动提醒变成基础服务费」

### 12.9 收敛判断（材料最终结论）

**已挖完**〔16:L193-198〕
- Today 官方 11 篇 + 媒体实测 7 篇 + **分析专题 13 个全**
- 安装包逆向：**81 页 / 183 API / 242 枚举 / 98 连接器**
- GitHub 逆向 7 个（5 个可运行）
- 论文 2 篇（Omni-Life 2,616 行 + Realtime-Venus 1,894 行）
- Muse 官方 3 篇 + 分析专题 3 个

**还能挖（价值递减）**〔16:L200-203〕：Muse 剩余 7 专题（中）· skyao 其他 10 个产品（中）· 行业页 50+（低）

**确定挖不到**〔16:L205-208〕
- **importance 公式 / 夜间构建规则 / prompt 字数分配 / Today Skills 清单 / 26 个缺失工具 / 完整连接器清单**
> 「原因统一：**都在服务端，或需真账号。**」

**结论：可以收敛**〔16:L212-219〕
> 三个信号：① 官方材料已穷尽 ② 反向工程已到底层 ③ 对标产品已看透
> **「剩下能挖的，已经从『不知道怎么做』变成了『知道怎么做，只差定参数』。」**
> **「下一步建议：A（实施三件）+ B（定参数），不再继续挖 C。」**

---

# 第二部分 · 五个指定专题深挖

---

## 专题 ① 功能完整性审计结论（03 + 06/07/08/09 的口径演进）

### ①-1 结论本体

| 问题 | 结论 | 出处 |
|---|---|---|
| 功能蒸馏全不全？ | **不全** | 〔03:L5〕 |
| 39 项对照 | **确证 20 项缺失或严重不完整** | 〔03:L5〕 |
| 官方 7 大块覆盖 | **7/7**（但只到「块」这一级） | 〔03:L305〕 |
| 81 页覆盖 | 覆盖 **35 页**，缺 **46 页**（大部分是登录 14 页 + 静态页，**业务页基本齐**） | 〔03:L306〕 |
| 37 张卡 | **只当「今日页的卡片」，没反推背后 19 个功能域** | 〔03:L307〕 |
| 27 个工具 | **覆盖 2 完整 + 5 部分 + 缺 20** | 〔03:L308, L166〕 |
| 242 组枚举 | **用了不到 20 组，200+ 组没进功能清单** | 〔03:L309〕 |
| 一句话 | **「做到『官方 7 大块 + 主要业务页』这一级，做到了 80%；但做到『工具 × 卡片 × 枚举』这一级，只做到 30%。」** | 〔03:L344〕 |

### ①-2 三个最严重缺口（材料自评排序）

| 序 | 缺口 | 硬证据 | 为什么最严重 |
|:-:|---|---|---|
| ① | **打电话**（不是记录，是能打出去） | 枚举 8 态 `queued→dialing→in_call→ended→dial_failed→rejected→cancelled→unknown` | **「我们只做了『通话记录』页，没意识到这个产品能主动打出去。」**〔03:L313〕 |
| ② | **技能 Skills** | `/skills`·`/skills/{name}?source=`·`counter.skills`·5 资产类型含 `skill` | **「连接器 → 技能 → 卡片三层，中间这一层我们整层没有。」**〔03:L315〕 |
| ③ | **模板 Templates** | `task_template.catalog_changed`·`automation_template.catalog_changed`·`type_not_found` | **「有目录、有版本、有变更通知。这是完整子系统，我们零记录。」**〔03:L317〕 |

### ①-3 口径演进链（**这是本批最容易被误用的东西**）

| 轮次 | 材料 | 总项数 | 已实现 | 部分 | 未做 | 备注 |
|:-:|---|--:|--:|--:|--:|---|
| 一 | 03（审计） | 39 | 16 | 3 | 20 | **粗分类·按页面/板块视角** |
| 二 | 06（总表） | **80** | 17（21.3%） | 22（27.5%） | 41（51.3%） | **细账·14 域**；修正「108 项/16 域」的错误 |
| 三 | 07（官网） | **88** | 17（19.3%） | 22（25.0%） | 49（55.7%） | +O1–O8 |
| 四 | 08（官方博客） | **96** | 17（17.7%） | 22（22.9%） | 57（59.4%） | +O9–O16 |
| 五 | 09（12 专题） | **102** | 17（16.7%） | 22（21.6%） | 63（61.8%） | +O17–O22 |

**口径宪法（07 的裁定，必须遵守）**〔07:L12-29〕
1. **判断功能全不全 → 以 102 项为准**（最新）
2. **判断机制挂在哪 → 用 39 项（粗分类）**
3. **覆盖率 43% 是按页面数算，51.3%/55.7%/59.4%/61.8% 是按功能项数算，两者不能相减、不能对比**
4. **同一批材料内出现两个数字时，以最新一轮为准，并在引用时写明轮次**

### ①-4 三个「白送」的结论（材料自己已经替我们总结好了）

1. **官方只给 7 块卖点，安装包给 81 页 + 37 卡 + 27 工具 + 242 枚举。** 两者不是矛盾，是**卖点层级 vs 实现层级**的差。
2. **「内容形态目录」（37 卡）比「功能块」（7 大块）信息量大得多**——19 个功能域全是从卡反推的。
3. **枚举是功能的「存在证明」**：有复杂状态的功能必留枚举。242 组里 200+ 组没被用过，等于**有 200+ 个功能点没进入我们的视野**。

### ①-5 审计自身的边界（引用时必须带上）

| 项 | 状态 |
|---|---|
| 19 个内容域 | **B 级**（从卡片 summary 反推，服务端生成逻辑不可见） |
| skills 页是否存在 | **深链有、page_tree 无**，未裁定 |
| 打电话前端入口 | **枚举证明状态机存在，但没定位到拨号 UI** |
| **53 vs 27 工具** | **manifest 报 toolCount=53，只提取到 27，另有 26 个未提取** |

〔03:L335-340〕

---

## 专题 ② APK 设备连接器实测（12 + 13 交叉）

### ②-1 实测时间与样本

| 项 | 值 |
|---|---|
| APK 实测（静态逆向） | 版本 **1.26.1**，`base.apk` **27,083,932 B**，包名 `ai.today.android.app.cn` |
| 设备连接器实测（动态） | **2026-11-18 20:21–20:25**（约 4 分钟窗口） |
| 测试环境 | 纯 Python + 手写 `node:https` Upgrade（Node 内置 WebSocket 不能设自定义头） |

〔12:L32-40, L84, L169〕

### ②-2 打通的 7 件事（全部带实测证据）

| # | 能力 | 关键参数 | 结果 |
|:-:|---|---|---|
| 1 | **Cookie → JWT** | `POST https://todayai.cn/api/token`，`{"audience":"https://api.todayai.cn","expiresIn":3600}`，Cookie `__Secure-better-auth.session_token` | 200，token 530 字符，**不需要手机** |
| 2 | **设备注册** | `POST /registry/devices`，**唯一合法组合 `clientPlatform=windows` + `clientType=desktop-app`**，`version=2.0.0`，`clientMachineId=<32hex>` | 201，返回 `device.id` |
| 3 | **工具注册** | ⚠ **PUT `/registry/devices/{id}/tools`**（材料另处称 POST `/v1/devices/{id}/tools`，矛盾未裁）；`executorType` 只能 `device_node` 或 `cloud_sandbox`；必须带 `description` | 200 `{"success":true,"aexSkillHash":[]}` |
| 4 | **工具已挂载验证** | `GET /v1/devices/{id}` | 返回 tools，**服务端自动补 `additionalProperties:false`、`riskLevel` 归一为 `medium`** |
| 5 | **WS 握手** | `wss://api.todayai.cn/ws?framesEnabled=false&ticket=<T>` + `Sec-WebSocket-Protocol: today-browser-v1` + `Origin: https://todayai.cn` | **101 + hello_ack ✅**（`framesEnabled=false` 是隐藏必需参数） |
| 6 | **心跳保活** | `heartbeatIntervalMs: 30000` | 30s 稳定 |
| 7 | **设备上线** | `GET /v1/devices/{id}` → `online:true` | ✅ |

〔12:L86-197〕

### ②-3 没通的最后一公里（这是全批最有价值的失败记录）

**阻塞症状（4 条，全部可复现）**〔12:L201-233〕

| # | 症状 | 证据 |
|:-:|---|---|
| 1 | WS 收到的 `cloud.devices_updated` **只有 `d_cloud`**（clientPlatform=cloud / clientType=cloud-sandbox / online=true） | 刚注册的设备不在列表 |
| 2 | 设备详情里 5 个 windows 连接器**全部 `connected:false`** | windows_shell / desktop / documents / downloads / other_files |
| 3 | `POST /v1/connectors/windows_shell/device-connect-event` → **202 受理，但状态未变** | 受理 ≠ 生效 |
| 4 | 挂 WS **5 分钟**，收到 hello_ack / devices_updated / event.push / heartbeat_ack，**没收到任何 `invocation.request`** | agent 侧从未发起调用 |

**已排除的替代路径**〔12:L229-233〕
- `/v1/browser/{id}/ticket` 的 `{id}` **不是设备 ID**（实测 400）
- `POST /v1/browser/sessions` → **404**
- Web JS 里只有 ticket/stream，**没有 create 端点**

**材料给出的原因假设**〔12:L235〕
> **「『连接』还需要设备侧通过 WS 上报实际能力握手，或走 app 专属确认流程。」** → **D 级推测，未验证**

### ②-4 这件事为什么改写了技术路线判断

| 旧判断（单一来源，11 的 protocol.js） | 新判断（APK + 实测） |
|---|---|
| Today 不是 agent 运行时 | Today **消息 API** 不是 agent 运行时，但**设备连接器通道是** |
| 消息体只有 text/image/file/voice/link 五种 part | 消息 API 确实只有五种 part（**不变**） |
| 没有 tool-call/tool-result | **消息 API 没有；设备连接器通道有完整 schema（InvocationRequest/Result/Progress/Cancel/Ack）** |
| 无法映射工具调用循环 | **可以映射，工具在自己设备上执行，云端 agent 自主决策调用** |
| 结论：做不到 | **结论：差最后一个握手** |

〔12:L336-342〕
> 材料原话：**「完全不同的技术路线判断。」**

### ②-5 实测的可复用价值（如果继续打）

1. **认证成本极低**：Cookie → JWT，纯 Python，无需手机、无需浏览器、无需模拟器。
2. **工具自注册是既定事实**：`capabilityId` 自定义（实测用 `dsh.echo`），schema 自定义 → **理论上可注册 `shell_exec` / `read_file` / `http_fetch` 等任意能力**〔12:L313〕。
3. **服务端会规范化你的 schema**：补 `additionalProperties:false`、归一 `riskLevel` → 说明服务端**真的在校验和存储**，不是黑盒丢弃。
4. **失败点明确单一**：只有「设备不在 agent 可见列表」一处，且 `device-connect-event` 已 202 受理 → **不是权限问题，是配对/握手流程问题**。
5. **风险提示**：这条通道如果打通，等于在 Today 上开了任意本地执行能力；材料未讨论其服务端风控（**安全影响未评估，属未覆盖**）。

---

## 专题 ③ 实测边界值（数字总表）

> 把 13 的全部数值 + 12/11 的体积与超时类数值，合成一张可查表。**每条都带实测日期或来源。**

### ③-1 上下文 / 长度

| 项 | 值 | 性质 | 出处 |
|---|---|---|---|
| 正文档位收下（实测） | **950 KB ≈ 237k token** OK | ✅ 实测 2026-11-28 | 13:L13 |
| 400 阈值（实测） | **1000 KB ≈ 250k token** → 400 Invalid request | ✅ 实测 2026-11-28 | 13:L14 |
| 官方声明上下文 | **200,000 token** | 官方 | 13:L16 |
| 实际上游读得下 | **23 万+** | 实测 | 13:L17 |
| 单条消息 schema 硬上限 | **1 MiB**（JSON 转义后口径） | 实测 | 13:L18 |
| 默认上下文 / 输出 | **200,000 / 64,000** | 代码常量 | 13:L136 |
| 老的上限（已废） | 18 万字符 ≈ 4.5 万 token = 声明窗口的 1/4 | 历史错误 | 13:L22-26 |
| 截断策略 | **头 60% + 尾 40%，中间截掉** | 代码常量 | 13:L29-34 |
| part 数上限 | **1..100** | 代码 schema | 11:L101 |
| text part 大小 | **≤ 1e6** | 代码 schema | 11:L97 |

### ③-2 时序 / 超时 / 轮询

| 项 | 值 | 出处 |
|---|---|---|
| 单次回复最长等待 | **30 分钟** | 13:L132 |
| 空闲超时（无事件即断流） | **90 秒** | 13:L133 |
| WS 建连超时 | **8 秒** | 13:L134 |
| 轮询间隔 / 每页 | **700ms / 50 条** | 13:L135 |
| 轮询（反代实现，另一层） | 起始 **200ms**，步长 **+100ms**，上限 **1s**，超时 **240s**，limit=3 | 04:L66-74 |
| JWT 有效期 | **3600 秒**，**提前 60 秒续期** | 04:L36-44 / 11 |
| ws_ticket 有效期 | **60 秒**（`exp:+60s`） | 12:L163-167 |
| longPollWaitMaxMs | **25000** | 11:L233 |
| 心跳间隔 | **30000 ms** | 12:L179 |
| devices_updated 推送 | 每 30s 或变更时 | 12:L189 |
| APK 实测窗口 | 2026-11-18 **20:21–20:25** | 12:L84 |

### ③-3 额度 / 计费

| 项 | 值 | 出处 |
|---|---|---|
| `usage.progress` | **已用**百分比（实测 26 = 已用 26%） | 13:L111-115 |
| `usage.progressText` | **剩余**（实测 "74% left"） | 13:L115 |
| 实测账号套餐 | Pro，`resetAt 2026-11-24`，`breakdown.tasks usedPercent=11` | 13:L112-118 |
| 到期字段 | **`entitlementEndsAt` 才是真到期**；`currentPeriodEndAt` 只是账单周期 | 13:L122 |
| 402 语义 | **quota**（付费墙在协议层） | 11:L208 / 07:L127-132 |
| 邀请重置档位 | **1 / 3 / 7 位**好友，最多 **3 次**；新用户 **1 次**，老用户不重复 | 11:L214-218 |
| 全球价 | **Pro $20/月 · Ultra $200/月** | 16:L69-70 |
| 国内价 | 基础版**永久免费**；注册送 **3 亿 tokens + 3 个月 Pro**（从 1 亿+1 月提到） | 16:L71-72 |
| 模型倍率 | **1× / 1× / 1× / 4× / 5× / 8× / 16×**（7 档） | 11:L190-196 |
| 单次报告 token（C 级） | 约 **400 万** | 07:L160 |

### ③-4 附件 / 文件

| 项 | 值 | 出处 |
|---|---|---|
| 附件上限 | **20 MB** | 13:L131 |
| 附件必须先上传 | `POST /v1/files` 拿 fileRef | 13:L221 |

### ③-5 凭据 / 加密参数

| 项 | 值 | 出处 |
|---|---|---|
| 信封格式 | `v10`（3B 前缀+12B IV+密文+16B tag）/ `TDK1`（4B magic+12B IV+16B tag+密文） | 11:L145-148 |
| 算法 | **AES-256-GCM** | 11:L150 |
| v10 KDF | PBKDF2 salt=`saltysalt`，**迭代 = 1**，SHA-1 | 11:L151 |
| TDK1 AAD | **magic 作为 AAD** | 11:L152 |
| 文件结构 | `head` + `.slot-a` + `.slot-b` + `.signed-out`（登出墓碑） | 11:L162-169 |
| JWT 形状（12 实测） | HS256，`kind:ws_ticket`，`aud:cloud-service-ws`，`sub:<accountId>`，`exp:+60s` | 12:L163-167 |
| access token 长度（实测） | **530 字符** | 12:L93 |

### ③-6 设备 ID / 客户端标识

| 项 | 值 | 出处 |
|---|---|---|
| 设备 ID 形状 | **`web_<uuid>`** | 13:L164 |
| uuid 派生 | `sha256(seed).hex` 取位拼接（第 3 段固定 `4`，第 4 段固定 `a`） | 13:L173-177 |
| 稳定性 | **同一账号每次启动都一样**（服务端不会看到一堆设备） | 13:L170 |
| 设备注册唯一组合 | `windows` + `desktop-app` | 12:L101-105 |
| 客户端协议版本 | `canonical-v1` / `messageProtocolVersion: canonical-v1` | 11:L228 / 12:L180 |
| 头部版本 | `x-app-version: 2.0.0` · `x-client-platform: web` | 13:L78 |
| 设备注册 version | `2.0.0` | 11:L109 / 12:L109 |
| WS 子协议 | `today-browser-v1` | 12:L158 |

### ③-7 体积 / 规模（可复核）

| 项 | 值 | 出处 |
|---|---|---|
| base.apk | **27,083,932 B** | 12:L35 |
| classes.dex + classes2.dex | **13,000,072 + 5,099,532 B** | 12:L39 |
| 反编译 java 文件数 | **15,326**（jadx 1.5.5） | 12:L40 |
| 连接器总数（实测 `GET /v1/connectors`） | **98** | 12:L239 |
| 页面数（asar） | **81**（17 组） | 03:L44 |
| 卡片数（.tckb 全解） | **37**（24 feed + 13 pinned） | 03:L74-119 |
| 枚举组数 | **242** | 03:L15 |
| 工具定义数 | **27**（manifest 报 53） | 03:L134-164, L340 |
| 实时事件数 | **44** | 03:L14 |
| API 数（材料自述） | **183** | 16:L196 |
| H5 字节/章节演进 | 109,099/21 → 196,758/26 → 224,664/29 → 243,622/30 → 268,065/33 → 280,600/34 → 292,778/35 → 300,976/36 | 04→13 各末尾 |

### ③-8 评测数字（论文层，非产品边界）

| 项 | 值 | 出处 |
|---|---|---|
| Omni-Life 视频 | **400**（277 合成 + 123 真实） | 05:L91 |
| 需干预视频 | **290（72.5%）** | 05:L92 |
| 应全程沉默视频 | **110（27.5%）** | 05:L93 |
| 干预节点 | **555**（inform 362 / warn 149 / feedback 29 / answer 15） | 05:L94-99 |
| 沉默区间 | **685** | 05:L99 |
| QA | **800**（400 内容 + 400 时机） | 05:L100 |
| Human Full Correct | **53.10%** | 05:L121 |
| 最强模型（MOSS-VL） | **4.48%** | 05:L122 |
| 人类/最强 倍数 | **11.9 倍** | 05:L135 |
| Venus-Omni（自家） | **2.07%** | 05:L126 |
| 多干预视频全灭 | 65 个全对全在单干预；**97 个多干预无一个全对** | 05:L150-151 |
| 帧采样 / 音频 | **1 FPS** / **16-kHz mono PCM** | 05:L262-263 |
| 分块 | MiniCPM/Gander/Venus **1s**；DuplexOmni **480ms**；Gemini/Qwen 200ms+640px | 05:L265-268 |
| 评分模型 | DeepSeek-V4-Flash-0731（temp 0，禁思考，**32 token**） | 05:L269 |
| 消融增幅 | Gemini 每 5s：Recall **+17.12pp**，多余响应 **0.57→5.16/分钟** | 05:L202-203 |
| 延迟恢复 | δ=10s 后 Recall +**0.36–5.95pp**；仍无法匹配 **≥93.20%** | 05:L212-215 |
| Venus 训练数据 | **2.8M** 样本 / 9 类；委派仅 **~6%** | 06:L160-174 |
| Venus 工具调用 | F1 **86.0** / Arg **53.1** / Pass@1 **43.0**（vs GPT-Realtime 87.6/68.0/60.0） | 06:L190-196 |

---

## 专题 ④ 7 专题精读要点（16 全文要点化）

> 七个专题 = **安全 / 隐私 / 价格 / 商业 / 可靠性 / 通道 / 设备**。每个专题的「已确证」「完全缺」「口径提醒」三分。

### ④-1 安全

| 维度 | 内容 |
|---|---|
| **已确证机制** | 对外动作先确认 · Shell 每次批准 · Computer Control 仅批准动作 · Chrome 可指定做到哪一步 · 任务三态（草稿→待确认→已完成）· 不可逆确认前不发生 |
| **完全缺（无公开资料）** | 提示注入防护 · 独立审查模型 · 凭证管理方式 · 漏洞赏金/外部审计/安全事件 |
| **口径提醒** | 官方承认「外部操作不一定都能撤销」；**它是确认式，不是防护式**——防「AI 主动做错」，不防「有人骗 AI 做错」 |
| **对标** | Muse 有 Sentinel 出站检查 / privsep / hatch-authd 代管凭证 / 替代令牌 / 48h 事件上报；**Today 全部无公开资料** |

> 一句话：**「一位拿了钥匙的住家客人」**〔16:L40〕

### ④-2 隐私

| 维度 | 内容 |
|---|---|
| **已确证口径** | 连接数据只用于回答+构建记忆，**不用于训练** · 团队称删除后**底层数据库完全不保留** · 渐进式授权 · 中国主体汇翮 · 国内外完全分开 · 登录诊断脱敏发 Sentry |
| **缺口** | 隐私政策原文 · 保存期限 · 导出/删除流程 · 录音第三方同意与声纹处理 |
| **口径提醒** | 团队口径（「完全不保留」）比能力页口径（「在产品支持的范围内」）**更强**；引用时以能力页为准，团队话作补充 |
| **⚠ 不得引用** | 「登录后扫描本地磁盘」——两篇综述都这么说但**无出处无官方回应**（D 级） |

> 一句话：**「黑箱式用户画像过不了信任这一关。」**〔16:L54〕

### ④-3 价格

| 版本 | 价格 | 备注 |
|---|---|---|
| 全球 Pro | **$20/月** | 日常工作 |
| 全球 Ultra | **$200/月** | 更复杂任务 |
| 国内 | **基础版永久免费** | 注册送 **3 亿 tokens + 3 个月 Pro**（从 1 亿+1 月提到） |
| 团队口径 | 订阅面向海外，**国内现阶段不收费** | — |

**上线**：全球 **2026-09-08** / 国内 **2026-09-24**，均无等候名单。
**⚠ 页面滞后**：官方博客 8 月还写「目前免费，付费计划以后可能有」，**没随 9-10 月订阅上线更新**。〔16:L67-80〕

### ④-4 商业

| 维度 | 内容 |
|---|---|
| 创始人 | **齐俊元**（Teambition 2019 被阿里 1 亿美元收购 → 阿里云盘 → 飞书产品副总裁 → 豆包 PC → 2025-11 离职创业） |
| 融资 | **2026-10-21 宣布超 2 亿美元首轮**，8 家：IDG · 腾讯 · 五源 · **蚂蚁** · 红杉中国 · 传音控股 · 同歌创投 · 上海交大菡源 |
| 节奏 | 3 月立项 → 9 月推出，**七个月** |
| **用户数** | **资料中完全没有**（重要：任何「Today 有多少用户」的说法都无据） |
| 模式 | 订阅 / token / 导购广告三条全被自己否；**唯一可能答案：主动提醒变基础服务费** |
| 战略 | 五要素缺一不可；不做垂直；终局像运营商和银行集中到少数几家 |

〔16:L82-106〕

### ④-5 可靠性（**官方零数字**）

| 判定 | 具体 |
|---|---|
| **官方量化** | **只有一条**：转写说话人归属错误率降 **>4pp** |
| **做得好** | 主动提醒（考试公告/模型发布/Suno 政策）· 图书馆检索「完全准确」· **4 任务后台并行** · 跨周记忆 · 确认后发邮件 · mod 汉化 15 分钟 |
| **做不好** | 归纳用户情况不准 · 安装步骤给笃定但无效的指令（耗 1 小时）· **轻问题处理过重**（足球陪练→写网页）· 挂号/缴费/订酒店/买机票**一个都进不去** |
| **用户两极** | 有人两分钟卸载 · 资深用户称交互「不够自然」 |
| **官方自评** | 「Today 还没做完」「并非冻结的企业 SLA」；主动性「**仍只有二三十分**」 |

〔16:L110-122〕
> **⚠ 这是「克制」的重要来源：官方从未公布任务完成率/出错率。任何百分比成功率都必须标注为自测或第三方。**

### ④-6 通道（**Today 没有自己的对外身份**）

| 通道 | 状态 | 关键判断 |
|---|---|---|
| 自有 App | 主入口 | 左单一对话 + 右简报/任务/记忆面板 |
| 国内微信 | **可绑** | 「不再打开 App，它更像是微信列表里的一个好友」 |
| 国际 WhatsApp | Soon | — |
| macOS Messages | **数据源**（读 iMessage，需 Full Disk Access） | **不等于对话入口** |
| 语音 | 将作为**「一等输入」** | 官方已表态 |

**★ 核心差异（全批最重要的架构分叉）**〔16:L135-141〕
> **官方不给智能体分配独立邮箱、号码或钱包。对外发送一律以用户名义、先经确认。**
> **Muse 走 Poppy 协议建智能体身份层；Today 不建。这是两条相反的路。**

**3 月放弃纯 IM 的两个原因**：① 没有 GUI 难引导 ② **没有客户端拿不到设备权限**〔16:L143-144〕

### ④-7 设备

| 端 | 能力 | 备注 |
|---|---|---|
| **macOS** | **权限最深**：读屏 · Computer Control · Shell · iMessage · Mail/Notes · 剪贴板 · 桌面与下载 | 「拿了钥匙」的来源 |
| **iOS** | Health · 照片 · 相机麦克风 · **锁屏 Live Activity 提醒录音** | Recording 的入口 |
| **Android** | Health Connect(14+) · 通知 · 应用使用时长 · **短信通话（仅直装版）** | — |
| Windows/Linux | 部分 Soon | — |
| **硬件** | **与合作伙伴一起做，不自己做** | 原「软件→硬件→模型」改为「软件与模型同时做」 |

**Recording 跨端分工**：会议室手机录 → 桌面读 Summary → 通勤追问。〔16:L148-160〕
**注册时必须给助手起名**（人格系统的入口），国内版还可设形象与对话风格。

### ④-8 七个专题合成一句话

> **Today 的安全是「确认式」不是「防护式」；Today 不建智能体身份层；国内外是两套独立服务；商业上「什么都还没定」。**〔16:L164-187〕

---

## 专题 ⑤ 外部情报里的 Today 架构线索（跨 04/07/08/11/12/13 综合）

> 这一节不是转述单份材料，而是**把六份材料互相咬合后能画出来的架构**。每条都标「单源 / 多源交叉」，并标证据等级。

### ⑤-1 双平面架构（消息平面 vs 设备平面）★ 最重要

```
┌─────────────────────────── Today 云端 ───────────────────────────┐
│                                                                  │
│   Agent Runtime（服务端；不可禁用）                                │
│   ├─ system prompt（服务端拼）                                    │
│   ├─ 人格 / 记忆 / 历史（服务端拼成一个大文本）                     │
│   ├─ 模型选择（账号级，目录从 /v1/pricing/status 现拉，倍率 1×–16×）│
│   └─ 工具（云端沙箱 + 连接器 + 设备）                              │
│                                                                  │
│   平面 A：消息平面 /v1/messages                                    │
│     · 只有 text / image / file / voice / link 五种 part           │
│     · 没有 tool-call / tool-result                                │
│     · 无真流式：event.push 推「完整快照」，客户端算前缀差           │
│     · target:new_task 可开隔离会话（不污染主对话）                  │
│                                                                  │
│   平面 B：设备/连接器平面（WebSocket）                             │
│     · /ws?framesEnabled=false&ticket=<HS256 JWT,60s>              │
│     · device.hello → cloud.hello_ack(heartbeatIntervalMs=30000)   │
│     · InvocationRequestMessage → 设备执行 → InvocationResultPayload│
│     · 有 Progress / Cancel / Ack / PendingInvocations(断线补发)    │
│     · 工具 schema: capabilityId/version/inputSchema/outputSchema/ │
│                    executorType(device_node|cloud_sandbox)/       │
│                    riskLevel/enabled                              │
│                                                                  │
└──────────────────────────────────────────────────────────────────┘
                    ▲ 双层认证：Better Auth Cookie → 短期 JWT(3600s) → Bearer
                    ▲ 伪流式 + 无 completion endpoint = agent 拥有全权
```

**证据链**：11:L28-51（无 completion endpoint / 五约束）· 11:L76-101（请求体+五种 part）· 11:L105-137（WS 链+伪流式）· 12:L18-28（设备连接器有 tool-call）· 12:L254-284（协议消息类型）· 13:L183-187（promptFromMessages：只取最后一条 user 消息）· 04:L108-120（纯文本 + 记忆注入在服务端）
**等级**：**A**（代码 + 实测），其中「服务端 prompt 具体怎么拼」为 **B/未知**（16:L206 明确列「prompt 字数分配」确定挖不到）

### ⑤-2 「记忆注入在服务端」的三重证据（这是最关键的机制结论）

| 证据 | 内容 | 出处 |
|---|---|---|
| ① 协议层 | `/v1/messages` **只接受一个 content 文本字段，没有 system role** | 04:L113 |
| ② 客户端层 | `promptFromMessages` **取最后一条 user 消息**，因为它「通常已经包含了 agent 拼好的上下文（system prompt + 历史摘要在里面）」 | 13:L183-187 |
| ③ 产品层 | 记忆分**四类（Living Memory）** + **层级分组（六大/七组）** + **三类生命周期** + **三级权限档（agent.read/agent.write/storage.local）** | 07:L80-87 / 10:L189-203 / 09:L40-50 / 03:L217 |

> **⇒ 结论：记忆的「存储结构」在客户端可见（asar 有页面/字段），记忆的「选取与拼装算法」完全在服务端。这解释了为什么 16:L206 把「importance 公式 / 夜间构建规则 / prompt 字数分配」列为确定挖不到。**

### ⑤-3 运行时定位：OS Agent + 云本双轨

| 事实 | 来源 | 等级 |
|---|---|---|
| 团队自述「原理上是 **OS Agent**，不局限于某一操作系统，设备网关按可扩展到更多设备设计」 | 09:L31-33 | A（团队原话） |
| **3 月放弃纯 IM 形态**：缺 GUI 难引导 + 缺客户端拿不到设备权限 | 09:L35-38 / 16:L143-144 | A（两处一致） |
| **Always-on cloud computers**（24h / 开浏览器 / 跑代码） | 07:L95 | A（官网页） |
| 云电脑配额未公开 | 07:L205 | — |
| 不使用 Agent Team：token 消耗更高、时延更大，只在代码 review 场景有价值 | 09:L37-38 | A（团队原话） |

### ⑤-4 产品层：Harness Layer 是官方明写的词

| 线索 | 内容 | 出处 |
|---|---|---|
| **Capabilities 页明确写 "Harness Layer"** | 与 Today Bench 并列 | 07:L92 |
| Harness 的职责定义（Venus 论文） | **「前台决定什么时候说，Harness 决定说什么和怎么说」** | 06:L34 |
| Harness 三阶段 | Capture（快照固定）→ Dispatch（一次路由决策 + schema 校验）→ Return（一次纯文本打磨 + 新鲜度过滤） | 06:L36-64 |
| 官方 Slogan | **`Knows you, acts before you ask.`** | 07:L76 |
| 国内标语 | **「懂你所想，为你先行」** | 10:L161 |
| Omni-Life 哲学 | **「该说时说，不该说时沉默」** | 04:L135-138 |
| Today Bench 有 **Proactive Restraint 主动克制** 维度 | 产品层把「沉默」做成了可评分项 | 08:L73-74 |

> **⇒ 这是全批最重要的「架构—哲学」闭环：官方既有 Harness Layer 这个工程词，也有「主动克制」这个评测维度，还有「acts before you ask」这个对外口号。三者是同一件事的三层表述。**

### ⑤-5 分层资产模型：连接器 → 技能 → 卡片

| 层 | 证据 | 状态 |
|---|---|---|
| 连接器 | **98 个**（实测 `GET /v1/connectors`）；官方页称 **55 项云集成**（可清点 50）；22/29 项设备权限 | A（两口径并存） |
| **技能** | `connector\|skill\|device\|automation\|component` 5 资产类型 · `/skills/{name}?source=` · `counter.skills` · **`aexSkillHash`（WS hello_ack 实测返回的空数组）** · 官方页 **Community Skills 社区技能市场** | A（多源交叉） |
| 卡片 | 37 张 .tckb（24 feed + 13 pinned）· 9 种卡片类型 · 7 种网格尺寸 · 22 个计费触达点 | A（asar） |

> **⇒ 「技能」是连接器和卡片**之间的可注册资产层**，且 `aexSkillHash` 是设备握手时上报的技能哈希数组**——说明技能可能也走设备侧注册，与工具同一条通道。**这是本批最值得继续查的架构线索，材料没有展开。**

### ⑤-6 主动化的实现线索（4 条，可直接映射到我们 3.0）

| 线索 | 内容 | 出处 |
|---|---|---|
| **双信号降频** | 主动消息「是否被回复」+「是否至少被读」两个都无 → 判为骚扰 → 降频 | 09:L54-59 |
| **五行为标签** | inform / warn / feedback / answer / **wait（沉默是显式行为）** | 05:L36-42 |
| **9 态投递 + 三种不发** | 5 种「不推」+ `deferred_dnd/suppressed/quarantined` | 04:L137-138 |
| **两锚点 + 门槛 + 例外** | 晨报/晚收；门槛「愿意让一个人特地来告诉你」；例外「上次查看后起了变化且还来得及做决定」 | 10:L45-50 |

> **⇒ 我们的 9 态投递（D6）对应「发不发」，Venus 五态对应「发没发出去」，Omni-Life 五行为标签对应「该不该发」。三层缺一层就断链。**

### ⑤-7 实时全模态（第二层能力，非页面）

| 线索 | 内容 | 出处 |
|---|---|---|
| Omni-Life 测的是**视频流 + 音频流**的实时判断 | 400 视频 / 555 节点 / 110 沉默视频 / 1 FPS + 16kHz | 05:L87-269 |
| 内部代号 **venus** | `venus-omni` / `venus-memory-v2` / `realtime-venus-omni`；记忆有**独立版本号** | 04:L162-171 |
| 双环 + 异步委派 | Interaction loop（听/说/让出）+ Capability loop（私有委派→隐藏执行→`<backend>` 回注） | 06:L23-64 |
| 打断后三种处理 | stop/reject · repair/update · redirect/follow-up | 06:L119-124 |
| **官方自曝最低分** | Venus-Omni 在 Omni-Life 上 Full Correct **2.07%**（人类 53.10%） | 05:L126 |
| 自研模型 | 「已经开始提前训模型，已有早期实验版本」 | 10:L122 |

> **⇒ 结论：Today 的商品形态是卡片助手，技术野心是实时全模态。两者之间靠 Harness Layer 桥接。这也解释了为什么「81 页里看不到实时全模态」——它不是页面。**

### ⑤-8 版本时序（引用数字时必须先对齐）

| 版本 | 对象 | 出处 |
|---|---|---|
| **1.22.7** | Today CN Desktop（Electron 43 + Next.js），GitHub 逆向目标 | 04:L18 |
| **1.26.0** | A3 机制推导基线 | 07:L37 |
| **1.26.1** | APK 样本（`ai.today.android.app.cn`） | 12:L38 |
| **1.27.1** | `prod.asar`（81 页 / 37 卡 / 27 工具 / 242 枚举 的来源） | 03:L14 |
| 官网当前 | 2026-11-28 快照 | 07:L37 / 10:L17 |
| **web 客户端 2.0.0** | `x-app-version: 2.0.0`（协议层版本，**不是 App 版本**） | 13:L78 |

> ⚠ **不得混用**：`1.27.1` 的 asar 统计 ≠ `1.26.1` 的 APK 事实 ≠ `1.22.7` 的协议。**同一份报告里出现两个版本号的数字，必须说明各自来自哪个版本。**

---

# 第三部分 · 跨材料一致性交叉核对（本报告的独立发现）

> 这一节不是材料原文，是**我在逐字读的过程中做算术/比对**发现的。每一条都给了复算过程。用途：回填前先修，避免把矛盾带进 SPEC。

## 3.1 源内自相矛盾（同一文件内部）

| # | 文件 | 矛盾 | 复算 | 建议裁定 |
|:-:|---|---|---|---|
| 1 | **03** | 「完整覆盖 **16**」但同格列 **36** 条并称「约 36 项基本对得上」〔03:L235〕 | 16+3+20=39 ✓ 与总项数 39 自洽；36 无法与 39 自洽 | **采信 16**；「36」判为列混淆 |
| 2 | **07** | 「Capabilities **六大**能力」实列 **7 条**〔07:L89-97〕 | 计 7（Layer+Bench 合并也还是 7） | 写「材料称六大，实列 7 项」 |
| 3 | **08** | 「云集成 **55** 项」分表相加 = **50**〔08:L156-165〕 | 5+5+4+8+5+8+6+9=50 | 写「官方称 55，可清点 50」 |
| 4 | **08** | 「**10 项**标 Soon」实列 **17 个**，且 **Jira** 不在分表中〔08:L167〕 | 列 17 | 写「材料称 10，实列 17，含 1 个孤儿项 Jira」 |
| 5 | **08** | 「设备权限 **22** 项」四平台相加 = **29**〔08:L169-176〕 | 7+11+6+5=29；差 7 = iOS 组 | 写「标题 22、可清点 29」，并标口径未说明 |
| 6 | **10** | 「记忆**六大**分组」实列 **7 组**〔10:L189-203〕 | 计 7（含「关键人员」） | 写「实列 7 组」 |
| 7 | **12** | 工具注册 **PUT**（§三-③ 标题明写「PUT 不是 POST」，POST 报 404）vs §五「工具热更新」写 **POST**（且明写「这是 POST，不是 PUT」）〔12:L113 / L280〕 | 方法互斥 + 路径不同（`/registry/` vs `/v1/`） | **未裁定，必须实测重验**；本批唯一阻塞级矛盾 |
| 8 | **12** | 协议消息类型「**18 个**」实列 **20 个**，文内另称「**35 个 DTO**」〔12:L254 / L254-276 / L27〕 | 列数 20 | 写「称 18（实列 20），另处称 35 DTO」 |
| 9 | **05** | 五类失败计数相加 = **5,104** > 分母 **4,674**；百分比相加 = **109.21%**〔05:L160-166〕 | 3223+148+219+450+1064=5104；68.96+3.17+4.69+9.63+22.76=109.21 | **采信分母前需回原文 Table 8**；暂按定性「F1 约占七成」使用 |
| 10 | **05** | 「**12** 人群/服务组」实列 **11 个**〔05:L83〕 | 计 11 | 回论文 Table 1/11 补第 12 组 |

## 3.2 跨文件矛盾

| # | 矛盾 | 甲说 | 乙说 | 裁定 |
|:-:|---|---|---|---|
| 1 | **Realtime-Venus 是不是 Today 自家论文** | 05:L302 把它列入「Today 自家论文」 | **06:L19 明确「不是 Today 官方论文」**（蚂蚁 Venus Team + 清华）；07:L139-141 用「蚂蚁是投资方」解释关系 | **采信 06**：不是 Today 官方论文，是投资方团队作品，且 Venus-Omni 参加 Omni-Life 评测 |
| 2 | **Omni-Life 规模（README vs 论文）** | 500 干预 / 103 沉默 / 11 模型（04，README） | **555 节点 / 110 视频 / 12 配置（05，论文）** | **采信论文**；引用必须标版本 |
| 3 | **上下文长度** | 04:L116「未知，可能 128k」 | **13 实测 237k 可读 / 声明 200k / 250k 报 400** | **采信 13 实测**；04 的「128k」作废 |
| 4 | **模型清单数量** | 04:L95「三个模型」 | **11:L190-196「七档带倍率」** | 不矛盾，**11 更全**（不同账号/套餐）；引用用 7 档 |
| 5 | **WS 握手参数** | 11:L115 `GET wss://api.../ws?ticket=<ticket>` | **12 实测必须 `?framesEnabled=false&ticket=`** | **采信 12**（实测）；11 的链不完整 |
| 6 | **端点数量** | 04:L76-86 六个 | **11:L45-72 十四个**；16:L196「183 API」 | 逐层扩展，非矛盾；**引用写明层级**（对外 6 / 逆向 14 / asar 183） |
| 7 | **设备连接器是否等于 tool-call** | 11:L243「没有 tools/function-calling 能力位」 | **12 实测设备连接器有完整 tool-call 协议** | **不矛盾**：能力位是**消息 API** 的；设备连接器是另一平面。**这正是 12 §九 C6 修正的内容** |

## 3.3 数字口径演进（同一指标不同轮次）

| 指标 | 轮 1 | 轮 2 | 轮 3 | 轮 4 | 轮 5 | 采信 |
|---|--:|--:|--:|--:|--:|---|
| 功能项数 | 39 | 80 | 88 | 96 | **102** | **102**（机制用 39） |
| 未做 | 20+ | 41 | 49 | 57 | **63** | **63** |
| H5 字节 | — | 109,099 | 224,664 | 268,065 | 300,976 | 以最新为准 |
| H5 章节 | — | 21 | 29 | 33 | **36** | 36 |

> **规则**：同一指标体系内**单调递增**（新增→再新增），但凡出现「重算」（如 108→80），说明前值是估的。07 与 06 都明确记录了「凭感觉估」的错误根因。

## 3.4 本报告的自我限制

| 项 | 说明 |
|---|---|
| 我没读的 | 清单外文件（00/01/02/14/15/17-21）；缺失的第 13 份；材料引用的外部原文（arXiv PDF、官网页、GitHub 源码）——我只读了材料的**转述** |
| 我不能验的 | 所有「实测」的具体过程（无原始日志/脚本产物）；论文表格的原始 PDF；asar/APK 原始字节 |
| 我做的独立工作 | 只做了**算术核对**与**跨文件比对**，以及 §3.1/3.2 的矛盾定位。**未做任何新的外部取证** |
| 因此 | 本报告是「**材料内容的可信索引 + 材料之间的矛盾清单**」，不是「Today 产品的事实全集」。事实全集仍需回到 A 级原始证据 |

---

# 第四部分 · 官方口径原文摘录（可直接引用的话术库）

> 用途：写 SPEC / 产品说明 / 对外文案时，避免把「我们的理解」写成「官方口径」。每条都标出处与等级。

## 4.1 产品定位（A 级，官方原文）

| # | 原文 | 出处 |
|:-:|---|---|
| 1 | 「大多数 AI 工具都是聪明的陌生人……**Today 就是为终结这个循环而造。**」 | 10:L26 |
| 2 | 「记忆存成一条条**可查看的事实**，而非一团搜不动的滚动记录」 | 10:L32 |
| 3 | 「首屏呈现即将发生和刚刚变化的事，**不会摆一个光标等你重新向模型做简报**」 | 10:L33 |
| 4 | 「在任何对外发送之前，**先等你的那声「可以」**」 | 10:L34 |
| 5 | 「**这些是弧线，不是复选框。** AI 个人智能体应该记得你要去哪儿，朝那里轻轻推你一把，**而不是每到周一就清零重来。**」 | 10:L85 |
| 6 | 「**Knows you, acts before you ask.**」 | 07:L76 |
| 7 | 「**懂你所想，为你先行**」（国内版） | 10:L161 |
| 8 | 「被了解，只有在**主动权始终在你手里**时才成立。记忆可读、可改、可擦除；**透明是设计要求，排在脚注之前**」 | 10:L79 |
| 9 | 「踩着你日程的点说话，**绝无因为模型能说就广播一番**」 | 10:L80 |
| 10 | 「目标从来不是把今天的清单清得快一点。是**把你的生活按月往前推**」 | 10:L81 |

## 4.2 主动性的边界（A 级，官方原文）

| # | 原文 | 出处 |
|:-:|---|---|
| 1 | 「**每条主动消息，都得是你愿意让一个人特地来告诉你的事**」 | 10:L49 |
| 2 | 「**除非自你上次查看后起了变化，而且关系到你还来得及做的决定**」（唯一例外） | 10:L50 |
| 3 | 「多个 AI 助理最重要的特质和价值来源」= **主动化**；个性化、模型、Infra、工程**都是给主动化铺路的** | 10:L106 |
| 4 | 「**个性化今天还不是共识。**」「**个性化是主动化的前提。**」 | 10:L115-116 |
| 5 | 三类不适合 Today 的人：不要记忆/跨应用执行者、**想要完全自主无确认步骤的智能体**、需要医疗诊断者 | 10:L52-56 |
| 6 | 「简报、连接器和 Skills 都在持续演进，**并非冻结的企业 SLA**」 | 09:L110 |
| 7 | 「今天的主动性**仍只有二三十分**」 | 09:L104 |

## 4.3 安全与权限（A 级，官方原文）

| # | 原文 | 出处 |
|:-:|---|---|
| 1 | 「没有用户的明确确认，Today **不会发邮件、不会挪动日历事件、不会给任何人发消息**。」 | 09:L82 |
| 2 | 循环：**察觉 → 检索 → 提议 → 等确认 → 执行** | 09:L84 / 10:L71 |
| 3 | **Shell 每次运行都需批准**（不是首次授权后长期有效） | 16:L13 |
| 4 | 任务三态：**草稿 → 待确认 → 已完成** | 16:L17 |
| 5 | 「外部操作**不一定都能撤销**」（官方承认） | 16:L30 |
| 6 | 比喻：**「一位拿了钥匙的住家客人」** | 16:L40 |
| 7 | 「在**产品支持的范围内**查看、修正或删除」（能力页口径，弱于团队口述） | 16:L49 |
| 8 | 连接数据**只用于回答用户和构建记忆，不用于训练** | 16:L47 |
| 9 | 团队：「删除之后**底层数据库完全不会保留**」 | 16:L48 |
| 10 | 「**黑箱式用户画像过不了信任这一关**」 | 16:L54 |
| 11 | **不给智能体分配独立邮箱、号码或钱包**；对外一律以用户名义 | 16:L137 |

## 4.4 评测与克制（A 级，官方原文）

| # | 原文 | 出处 |
|:-:|---|---|
| 1 | *"provide useful help at the right moment and **stay silent when help is unnecessary**"* | 04:L135 |
| 2 | 「**适当的沉默是一种显式行为，而不是缺失响应。**」 | 05:L254 |
| 3 | 「**更高的干预覆盖率会伴随更多的多余输出**」 | 05:L204 |
| 4 | 「**『多嘴』是硬错，不是扣分项。**」 | 04:L157 |
| 5 | 「权重是**穿着白大褂的意见**」→ 无加权算术平均 | 08:L93 |
| 6 | 「**序数是营销工具**」→ 只给分数不排名 | 08:L101 |
| 7 | 「**永远不给裸数字**」（每个总分必带覆盖率标签） | 08:L95 |
| 8 | 「没有记录就没有分数」「未测不等于零分」 | 08:L85-87 |
| 9 | 五个评分规则 + 四条承诺 + **第一个指标是 CER** | 08:L83-102 |
| 10 | 「转写记得住词，但**不知道词指向什么**」 | 08:L116 |
| 11 | 「**不了解你的工具，把每场会议都当作孤立的档案，你的项目于是慢慢变成一座档案馆。**」 | 08:L144 |

## 4.5 商业与战略（A/B 混合）

| # | 原文 | 出处 | 等级 |
|:-:|---|---|:-:|
| 1 | 五要素「**如果缺一个要素，这件事就不要做了**」（模型/个性化/Infra/产品定义/获客/硬件） | 10:L102 | A（访谈） |
| 2 | 「**任何依靠用户习惯、懒惰和不知情形成的平台优势，都会被打破。**」 | 10:L145 | A（访谈） |
| 3 | 「个人 AI 真正该回答的是：**我们如何能过更有意义的人生？**」 | 10:L151 | A（访谈） |
| 4 | 「**我也没有想清楚**」（导师价值如何变现） | 10:L141 | A（访谈） |
| 5 | 「都不够好，因为和用户的目标不完全一致」 | 10:L137 | A（访谈） |
| 6 | **唯一可能的答案：主动提醒变「基础服务费」** | 16:L100 | B（自述转述） |
| 7 | 「用市场上最高的效率帮他获得，即使加上合理的服务费，结果还是比其他方式更好」 | 10:L140 | A（访谈） |
| 8 | 用户两极分化，「留存曲线会出现明显的**翘尾**」 | 10:L127 | A（访谈） |

## 4.6 第三方原文（C 级，必须标注来源）

| # | 原文 | 出处 |
|:-:|---|---|
| 1 | 「我开始怀疑的不是 Today 有没有能力，而是**它判断不了「轻重缓急」**。」（极客公园） | 10:L241 |
| 2 | 「**模型可以跨市场复用，接口却需要一家一家打通**」（极客公园） | 10:L249 |
| 3 | 「**AI 是不担责的。这种权限和责任的不对等，是 AI 行业的结构性问题**」（极客公园） | 10:L250 |
| 4 | 「由 agent 代劳的多是**非熟人网络的琐事**，微信沉淀的是熟人社交」（团队理由·第三方转述） | 09:L69 |
| 5 | 「用到后来不再打开 App，**它更像是微信列表里的一个好友**」（极客公园） | 16:L130 |
| 6 | Muse 9 月被曝**近 19 万条**对话记录泄露 | 10:L254 |
| 7 | 「单次报告消耗约 **400 万 tokens**」（SMZDM） | 07:L160 |

---

# 第五部分 · 结论：本批材料的价值与缺口

## 5.1 价值排序（我的判断，非材料自评）

| 排序 | 材料 | 为什么值钱 | 不可替代性 |
|:-:|---|---|---|
| **1** | **13 实测边界值** | 全批唯一「实测日期 + 实测结果」的数值层；直接决定参数怎么定 | 不可替代（要重跑需要真账号 + 代码） |
| **2** | **12 APK + 设备连接器** | 唯一**推翻既有结论**的材料；把「做不到」改成「差一步」 | 不可替代（要重做需要 APK + 4 分钟实测） |
| **3** | **03 功能完整性审计** | 唯一做**四路交叉**（官方/安装包/枚举/工具）的材料；结论最锋利 | 部分可替代（asar 还在） |
| **4** | **11 GitHub 逆向** | 真实端点 + 请求体 + 加密方式；把「听说」变「知道」 | 部分可替代（仓库还在） |
| **5** | **05 Omni-Life 论文** | 沉默/主动的唯一量化基准；人类 53.10 vs 最强 4.48 | 可替代（arXiv 公开） |
| 6 | 10 官方原文 + 晚点 | 产品哲学与设计意图的最完整表述 | 可替代（skyao 存档） |
| 7 | 06 Realtime-Venus | 双环/委派/长视频记忆的工程模板 | 可替代（arXiv 公开） |
| 8 | 16 七专题 | 安全/隐私/商业/可靠性/通道/设备的结账页 | 可替代 |
| 9 | 08 官方博客 | Today Bench + Recording + 55 集成 + 22 权限 | 可替代 |
| 10 | 09 十二专题 | 团队自述（OS Agent / 记忆三类 / 双信号 / 二三十分） | 可替代 |
| 11 | 07 外部渠道 | 口径宪法（§conflict）+ 14 个发现 | 部分已被后续轮次覆盖 |
| 12 | 04 外部情报 | 协议入门 + Omni-Life 首次引入；但上下文/模型数已被后续推翻 | 部分作废 |

## 5.2 五个专题的最终答案（对委托的直接回答）

**① 功能完整性审计结论**
> **不全。** 39 项对照确证 20 项缺失；官方 7 块覆盖 7/7 但只到「块」级；81 页覆盖 35 页；27 工具只完整覆盖 2 个、缺 20；242 枚举用了不到 20 组。三个最严重缺口：**打电话 / 技能 Skills / 模板 Templates**。最新账：**102 项 = 17 已实现（16.7%）/ 22 部分 / 63 未做（61.8%）**，但 **M 域实时全模态 6 项 100% 缺失**。

**② APK 设备连接器实测**
> APK **1.26.1**（27,083,932 B）。**打通 7 件**：Cookie→JWT（无需手机）· 设备注册（唯一组合 `windows`+`desktop-app`）· 工具注册（实测 200，服务端自动补 `additionalProperties:false`、`riskLevel` 归 `medium`）· WS 握手（**`/ws?framesEnabled=false&ticket=`** 是唯一通法）· 心跳 30s · 设备 online=true。**唯一没通**：设备不在云端 agent 可见列表（`cloud.devices_updated` 只有 `d_cloud`），5 个 windows 连接器全 `connected:false`，`device-connect-event` 202 受理但不生效，挂 5 分钟无 `invocation.request`。**意义：把「Today 不能原生工具调用」改写为「有通道，差最后一个握手」。**

**③ 实测边界值**
> 上下文 **950KB≈237k OK / 1000KB≈250k 报 400**（官方 200k，单条 schema **1 MiB**，截断 **头 60%+尾 40%**）· 附件 **20MB** · 回复最长 **30 分钟** · 空闲断流 **90 秒** · WS 建连 **8 秒** · 轮询 **700ms/50 条** · 默认 **200,000/64,000** · `usage.progress` = **已用**（26）vs `progressText` = **剩余**（"74% left"）· **`entitlementEndsAt` 才是真到期** · 不注册设备握手 → **4003 断开** · 传错 optionId → **403 auth.forbidden** · 模型倍率 **1/1/1/4/5/8/16×** · 设备 ID **`web_<uuid>`** 由账号种子 SHA256 派生。

**④ 7 专题精读要点**
> **安全 = 确认式而非防护式**（有 HITL、Shell 每次批准；**无提示注入防护、无凭证隔离、无审计/赏金**）——「防 AI 主动做错，不防有人骗 AI 做错」。**隐私**：不用于训练、删除不保留、渐进式授权、汇翮主体、国内外完全分开；「登录扫描本地磁盘」**无出处不得引用**。**价格**：全球 $20/$200，国内永久免费 + 3 亿 tokens + 3 个月 Pro。**商业**：2 亿美元 8 家（含蚂蚁）、七个月、**无任何用户数字**、三种模式全被自己否。**可靠性：官方零数字**，唯一量化 >4pp，团队自评主动性「二三十分」。**通道**：自有 App 为主 + 微信可绑，**不给智能体独立邮箱/号码/钱包**（与 Muse Poppy 相反）。**设备**：macOS 权限最深，硬件找合作。

**⑤ 外部情报里的 Today 架构线索**
> **双平面架构**：消息平面（`/v1/messages` 五 part、无 tool-call、伪流式快照推送、`target:new_task` 隔离会话）+ 设备/连接器平面（WS + `framesEnabled=false` + Invocation 全套 + 设备侧执行）。**`/v1/messages` 只吃一个 content 字段 → 记忆/历史/人格全部服务端拼**（这解释了「prompt 组装算法挖不到」）。**双层认证**（Better Auth Cookie → 3600s JWT，提前 60s 续期）。**Agent 拥有全权且不可禁用**（no completion endpoint）。**运行时 = OS Agent + 云本双轨**（always-on cloud computers + 设备网关；3 月弃纯 IM 因缺 GUI 与设备权限）。**三层资产 = 连接器(98/55) → 技能(`aexSkillHash`) → 卡片(37)**。**主动化四件套** = 双信号降频 + 五行为标签 + 9 态投递 + 两锚点门槛。**第二层能力 = 实时全模态**（venus-omni，非页面）。

## 5.3 回填前必须先做的 5 件事（按顺序）

| 序 | 做什么 | 为什么 | 依据 |
|:-:|---|---|---|
| 1 | **裁定 12 的 PUT vs POST** | 本批唯一阻塞级矛盾；影响「工具注册」这条技术路线的可行性判断 | §3.1-#7 |
| 2 | **回原文核 Omni-Life Table 8 分母** | 5,104 vs 4,674，五类失败占比不可加总；F1=68.96% 只能定性用 | §3.1-#9 |
| 3 | **统一 Omni-Life 规模口径**（555/110/12，非 500/103/11） | README 与论文两套数字，任何对外引用前必须定版 | §3.2-#2 |
| 4 | **写清每个数字的版本来源**（1.22.7 / 1.26.0 / 1.26.1 / 1.27.1 / web 2.0.0） | 四份材料的数字来自四个不同版本，混用即失真 | §3.2 / ⑤-8 |
| 5 | **把 6 处源内计数错误（03/07/08×3/10/12）写成勘误** | 否则后续报告会继续引用错数 | §3.1 |

## 5.4 本批材料没解决、也不该由本批解决的事

| 项 | 状态 | 归谁 |
|---|---|---|
| importance 公式 / 夜间构建规则 / prompt 字数分配 / Skills 清单 / 26 个缺失工具 / 完整连接器清单 | **确定挖不到**（在服务端或需真账号） | 只能靠真账号或服务端行为推断 |
| 通知/投递深链的完整实现（material 里的 `_r_layer_trigger` 类问题） | 本批未涉及 | 需回 00/01/02 等其它批次材料 |
| 设备连接器最后一公里 | **未通，原因假设 D 级** | 需继续实测（设备侧能力握手 / app 专属确认流程） |
| 实时全模态的工程可行性 | 只有论文方法，无工程实现 | 需模型层决策，非 H5 范畴 |
| 用户数据指标（用户数/留存绝对值/成功率） | **官方零公开** | 不可得，不得估算 |

---

# 附录 A · 证据出处索引（按主题跳转）

| 主题 | 主要出处 |
|---|---|
| 官方 7 大功能块 | 03:L28-34 |
| 81 页 / 17 组 | 03:L44-65 |
| 37 卡（24 feed + 13 pinned） | 03:L74-119 |
| 19 个内容域 | 03:L121-130 |
| 27 工具 + 覆盖判定 | 03:L134-166 |
| 深链隐藏功能 | 03:L170-192 |
| 242 枚举精选 | 03:L196-226 |
| 前端展现→机制约束 | 03:L270-296 |
| 三缺口（打电话/技能/模板） | 03:L313-317 |
| 三域名 + 鉴权四步 | 04:L26-44 |
| 对话协议 + 三陷阱 + 轮询 | 04:L49-74 |
| 6 端点 / 3 模型 / pricing | 04:L76-106 |
| 三限制 + 记忆注入结论 | 04:L108-120 |
| Omni-Life 首次引入 | 04:L127-182 |
| 五行为标签 / ICF / 三维 | 05:L36-68 |
| 数据集精确数字（555/290/110/685/800） | 05:L87-100 |
| 主结果 Table 4 | 05:L119-135 |
| 四反直觉 / 五失败 / 消融 / 延迟 | 05:L141-217 |
| persistent task state 工程方向 | 05:L223-239 |
| Venus 双环 / Harness 三阶段 / 五态 | 06:L23-82 |
| 八 token / 三流 / 全双工 / 委派实例 | 06:L84-148 |
| 长视频记忆 / 训练数据 / 工具调用 | 06:L150-196 |
| 80 项功能总表 + 三洞 + 优先级 | 06:L210-253 |
| 口径宪法（§conflict） | 07:L12-39 |
| 底部导航 / Slogan / Living Memory / Capabilities | 07:L62-97 |
| Scheduled Tasks / Body Signals / 模型 ID / 402 | 07:L99-132 |
| 中国版登录 / 蚂蚁 / 齐俊元 / iOS / Mac | 07:L134-158 |
| Today Bench 12 维度 | 08:L53-108 |
| Today Recording 五环 + 五边界 | 08:L112-149 |
| 55 云集成 + 22 权限 | 08:L152-176 |
| 中国版 vs 国际版 | 08:L180-191 |
| OS Agent / 记忆三类 / 双信号 | 09:L29-61 |
| 不碰交易 / Claude Opus 5 / 安全 / 商业 | 09:L63-97 |
| 两自评（二三十分 / 没做完） | 09:L103-110 |
| 官方三设计选择 / 两锚点 / 日周期 | 10:L28-73 |
| Meet Today 三支点 / 弧线 / 三类智能体 | 10:L75-93 |
| 晚点十判断 | 10:L99-153 |
| 国内版官网四数据块 | 10:L156-224 |
| 极客公园十天实测 + 三道坑 | 10:L228-260 |
| no completion endpoint + 五约束 | 11:L28-51 |
| 14 端点 / 请求体 / 五种 part | 11:L45-101 |
| WS 握手链 / 伪流式 | 11:L103-137 |
| 凭据双信封 + 双槽位 | 11:L141-186 |
| 7 档模型倍率 | 11:L188-198 |
| 错误码 / 邀请 / 能力位 | 11:L202-243 |
| 工具模拟 REPLY_PROTOCOL | 11:L247-276 |
| 推翻 tool-call 结论 | 12:L8-28 |
| APK 事实 + endpoint 配置 | 12:L32-55 |
| 安全机制（0 命中） | 12:L57-76 |
| 设备连接器实测 7 步 | 12:L86-197 |
| 未通最后一公里 | 12:L201-235 |
| 98 连接器 | 12:L239-250 |
| 协议消息类型 + 热更新 | 12:L254-284 |
| 上下文实测 950KB/1000KB | 13:L9-18 |
| 截断 60/40 + 转义字节 | 13:L27-51 |
| mock vs 真账号模型 | 13:L54-64 |
| X-Client-Capabilities 11 项 | 13:L68-78 |
| 三坑（4003 / 403 / 量纲） | 13:L82-106 |
| 额度结构 | 13:L109-122 |
| 运行时限制表 | 13:L126-136 |
| 三种登录 + 手机号规范 | 13:L140-157 |
| 设备 ID `web_<uuid>` | 13:L161-177 |
| promptFromMessages | 13:L181-187 |
| SSE 错误处理 | 13:L191-195 |
| token 估算 | 13:L199-210 |
| 安全 / 隐私 / 价格 / 商业 / 可靠性 / 通道 / 设备 | 16:L6-160 |
| 七篇四认知 / 收敛判断 | 16:L164-221 |

---

# 附录 B · 本报告的核对记录（可复现）

| 核对项 | 方法 | 结果 |
|---|---|---|
| 12 份文件全部读完 | `read` 逐文件全量 | ✅ 3,230 行无跳过 |
| 05 Table 2 加总 | 手算 inform/warn/feedback/answer/节点/沉默/QA | ✅ 全对（555/685/800） |
| 05 Table 7 加总 | 68+157+330 | ✅ 555 |
| 05 Table 8 加总 | 3,223+148+219+450+1,064 vs 4,674；百分比求和 | ❌ **5,104 / 109.21%**（已列矛盾 #9） |
| 05 主结果倍数 | 53.10 / 4.48 | ✅ 11.85 ≈ 11.9 |
| 06 功能总表加总 | 各域项数；17+22+41 | ✅ 80 |
| 06 百分比 | 17/80 | ✅ 21.25% ≈ 21.3% |
| 07 百分比 | 17/88, 22/88, 49/88 | ✅ 19.3/25.0/55.7 |
| 08 云集成加总 | 5+5+4+8+5+8+6+9 | ❌ **50 ≠ 55**（矛盾 #3） |
| 08 Soon 计数 | 逐项点 | ❌ **17 ≠ 10**（矛盾 #4） |
| 08 权限加总 | 7+11+6+5 | ❌ **29 ≠ 22**（矛盾 #5） |
| 09 百分比 | 17/102, 22/102, 63/102 | ✅ 16.7/21.6/61.8 |
| 10 记忆分组计数 | 逐组点 | ❌ **7 ≠ 六大**（矛盾 #6） |
| 10 六场景 / 九类故事 | 逐项点 | ✅ 6 / 9 |
| 11 端点计数 | 逐行点 | ✅ 14 行 |
| 11 模型倍率 | 逐行 | ✅ 7 档 |
| 12 协议消息类型计数 | 逐项点 | ❌ **20 ≠ 18**（矛盾 #8） |
| 13 X-Client-Capabilities | 逐项点 | ✅ 11 |
| 07 Body Signals vs 10 身体信号 | 逐字段比对 | ✅ 完全一致（8h14m/83.6ms/2800/44） |
| 07 Scheduled Tasks vs 10 四节奏 | 逐行比对 | ✅ 完全一致（2h/工作日9:00/周二四20:30/每日18:30） |
| 09 弃纯 IM 原因 vs 16 | 逐条比对 | ✅ 一致（缺 GUI + 缺设备权限） |
| 05 Realtime-Venus 归属 vs 06 | 措辞比对 | ❌ 矛盾（已列 #05/06，裁定采信 06） |
| 04 上下文「128k」vs 13 实测 | 数值比对 | ❌ 已被推翻（裁定采信 13） |

---

**报告结束。全文 5 部分 + 2 附录；覆盖 12 份材料 / 3,230 行 / 135,925 字节；独立发现 10 处源内矛盾 + 7 处跨文件矛盾 + 22 项算术核对（15 项通过、7 项不通过）。**
