# 第七轮 Today-Align · V1 独立 fresh-eyes 用户走查报告

> 走查人：V1（未参与实现，独立 fresh-eyes；只读产品）。分支 `dsh/ta-v1-walk` / worktree `D:\r3tmp\wt-ta-v1-walk`。
> 脚本：`scripts/today-align/e2e/user-walk.cjs`（可复跑；从登录页 `user-login.html` 起真点，真实模型，副本数据）。
> 证据：`docs/handover/today-align-walk/evidence/user-walk-before*.json`、`...-after.json` + 截图 `docs/handover/today-align-walk/shots/<before|after>/**`。
> 状态：**before 已完成；after 待 lead 就绪后复走（本文件 after 章节在复走后追加）**。
> before 走查时间：2026-12-15 04:45–04:51（Asia/Shanghai；UTC 2026-12-14 20:45–20:51）。after：待填。

---

## 0. 结论速览

### before

- **S0：0 项**（未见数据串号/不可完成/严重误导到无法继续）。
- **S1：16 项**（测试味/假个性化/原始报错/数字不一致/重复测试任务；详见 §3）。
- 6 项体感评分（before）：懂我感 **2**、真实感/无测试味 **1**、鲜活感 **2**、可信感 **2**、顺手/想用 **2**、材料像人写的 **2**（满分 5；after 要求每项 ≥4 且不低于 before）。
- before 能走通的主路径：登录 →（首次引导可完成/可跳过）→ Today → 对话 11 条核心探针全部有回复（无超时）→ 任务/看板/详情/材料 → 记忆 → 照见/点子/动态/关系/全景/搜索/资源库/云端 → 我的 → 数据源/健康演示 → admin → 登出。**pageerror = 0**；主线未崩，但首屏「读不到简报」+ 大量测试污染/自夸发现/raw 报错/数字矛盾让体感明显像“测试场”。
- 走查中确认的正面项：`整理今天的安排`/`把这周复盘一下` 给自然文字，未出行动草案/“确认建成任务”；`明天下午提醒我交方案` 真设提醒（12/16 14:00）；`帮我记一件事`（空发）先反问「记什么？」；`帮我回消息` 合理要原消息；`带豆包去洗澡 · 照护安排` 有真实产物（无待补）；灵感/快捷点击只填输入框不自动发；引导三步可完成；768/1280 五页无横向溢出；深浅跟随系统；PST 与 CST 的头部日期一致为 12/15；登出后回登录、受保护页 302 回登录；普通用户 `/admin` 403。

### after（复走后填）

- 待填：S0/S1 复验结果、6 项分数、对比、遗留问题。

---

## 1. 走查方法、环境与限制

### 1.1 方法

- Playwright Chromium（headless），主视口 **390×844**（locale `zh-CN`、时区 `Asia/Shanghai`、浅色）；补 768×900 / 1280×900、深色（`emulateMedia colorScheme=dark`）、时区对照（`America/Los_Angeles`，UTC-8）。
- **从 `user-login.html` 开始**：`#accountInput` / `#passwordInput` / `#loginPwdBtn` 真填真点 → 等 `/tomorrow.html`。不是只看 API。
- fresh browser context 没有 localStorage：beta05 回访也会看到首次引导（=老用户换新设备）。按真实用户处理：U1 点「先逛逛」跳过（见 S2-01）；U2 新用户走完整三步引导。
- 探针：11 条核心以 **UI 真发**（fill `#composerInput` → click `#sendBtn` → 等流式结束+文本稳定）执行；额外 3 条在 before 尝试时 3831 被停（连接被拒），未覆盖（见 §5/§9）。
- 记录：每步时间、URL、DOM 原始文本、点击对象、回复全文、按钮/链接、pageerror、console error、≥400 响应、requestfailed、截图。全部落在 evidence JSON + `shots/<phase>/`。
- 安全：只对回环副本实例；拒绝 3803/3804/3805；U2 随机新账号仅离线 `provisionAccount` 到传入的副本 `before-authn.sqlite`（不落盘密码/cookie；未用生产 authn/数据）。业务点击/生成只影响副本。

### 1.2 复跑命令

```powershell
# before（已跑；3831 副本）
node scripts/today-align/e2e/user-walk.cjs --phase before --base http://127.0.0.1:3831 `
  --authn-db D:\r3tmp\run7\before-authn.sqlite
# after（待 lead 给 after 副本路径）
node scripts/today-align/e2e/user-walk.cjs --phase after --base http://127.0.0.1:3832 `
  --authn-db D:\r3tmp\run7\after-authn.sqlite
# 可选：--mode all|u1|u2|probes|responsive  --probes core|all|extra|none  --skip-extra 1
```

脚本产物：`evidence/user-walk-<phase>.json`（U1+U2 一次跑完时合并；分开跑用 `--out` 分别输出）与 `shots/<phase>/u1|u2|u3|responsive|probes/*.png`。

### 1.3 before 环境与**证据污染说明（重要）**

- 3831 起于基线 build（`.next/BUILD_ID` 时间 12:33:31，main worktree `dsh/today-align-r7-20261214` HEAD 当时为基线 85eb54c7 + 文档提交），`NODE_ENV=production`；只读副本 `D:\r3tmp\run7\before-data` + `before-authn.sqlite`。
- **走查中途（12:48:21）lead 把 A1/A2/A4/A5/P0/V2 合入 main worktree**：`public/tomorrow.html`、`public/js/tomorrow-chat.js`、`public/tomorrow-inspiration.js` 等被替换（inspiration 从基线 5880B 静态 6 条 → 27903B 含 A4 `suggestions/通用起步` 代码），而 `.next` 仍是基线 build。`next start` 从磁盘直读 `public/`，所以 **3831 自 20:48:21 起变成「合并后前端 + 基线后端」混合态**（新前端调 `/api/tomorrow/suggestions` 得 404，落「没连上数据·通用起步」兜底）。
- 影响范围：
  - **U1 20:45:09–20:48:00 段（登录/首屏/灵感/快捷/11 探针/任务/记忆/照见…系统）是纯基线** —— 本文所有 S1-关键发现都来自这段，有效。
  - U1 末尾（20:48:20 登出之后）的 `responsive`/时区截图与 U2（20:49:36–20:50:41）是**混合态**，文内已逐条标 `[混合态]`；其基线后端行为（`/api/tomorrow/brief` 404、`/api/tomorrow/review` 405、空账号材料 raw 报错等）仍成立，但 UI 文案/灵感兜底不代表纯基线。
  - 额外 3 条探针（`给这件事列个待办计划`/`帮我做一个可视化哎。`/`把客户提案改成给客户看的版本`）：20:51:28 起发送时 3831 已被停（`ERR_CONNECTION_REFUSED`），3 条均回「没连上回复服务：刚才出了点小状况，这轮没成。这条没成。 重试」→ **before 未覆盖**；错误文案本身人话+有重试（正面 U5 观察），但不是产品正常路径结论。
- 结论：before 是“基线（U1 核心）+ 混合（U2/响应式）”的参考基线；门禁以 **after 复走** 为准。after 为集成后干净副本 + 干净 build。

---

## 2. 六项体感评分（1–5；after 每项需 ≥4 且不低于 before）

| 维度 | before | 理由（证据） |
|---|---|---|
| 1) 懂我感 | **2** | 有真实的人/事：画像提到豆包、豆丁、王总、产品评审、季度报告；点子在首轮基线 pass 里也确实贴着「季度报告拆节 / 苏州年会出行小卡 / 豆包洗澡预约 / 陪爸爸钓鱼」；`today-plan` 答出交房租/季度报告/取快递。但：首屏「重要发现」是助手自夸、灵感是固定 6 句、照见 10 条里 9 条是测试提问/元词、Today 说 28 张实际可见 2 张、周报模板直接 raw 报错。 |
| 2) 真实感/无测试味 | **1** | 记忆画像首句「你的姓名条目是 GA26测试员」；facts 有「GA26多轮测试，我的工位在 27 楼东侧」「验收任务a5be3a开会」「我替你办成了：任务《睡觉》已经完成」「我替你办成了：生成了文件《客户提案.docx》」「我是你的开发者…后端怎么调整」「你不希望演示文稿做成 11 页」；照见「我是做什么工作的/我平时爱喝什么/我住在哪个城市/我睡得好不好/你好/people/health/life」；任务「交季度报告」×2、「一分钟后提醒我」×3、看板 81 条里大量「回归测试·后天交材料」「回归验证任务355817」；通知中心「验收例程-到点提醒」「验收提醒-通知中心」。 |
| 3) 鲜活感 | **2** | 会变的部分真实：新生成材料立即出现在「带豆包去洗澡」任务材料区（周报/照护安排/照护清单/旧周报），设提醒后出现「交方案 12/16 14:00」卡，记忆写入后画像重写。但 Today 首屏简报读不到/无批次流、实时组件为空、灵感固定 6 条无「换一批」、Today 快捷 4 条静态、动态仍是通用 AI 资讯，整体“今天因我而变”的感觉弱。 |
| 4) 可信感 | **2** | 材料带「依据 N 条来源 / 待补 N 处 / 第 N 版」元信息（照护安排 7 来源 0 待补、周报 7 来源 2 待补、提案 1 来源 1 待补）且待补 ≤2；健康演示明确标「演示数据（非真实健康数据）」。但：`/api/tomorrow/brief` 404 导致「今日简报暂时没读到」；hero 28 张 vs 可见 2 张；复盘「记忆新增 9 条」但无法与记忆页 70 条/新增口径对上（见 S2）；重复任务、过期测试任务混在列表；`系统页` 动态标签写「按你的指示筛的资讯」但实际是通用 AI 资讯；系统风险卡裸露 `pendingCount`/`threshold`/`createdAt`/`当前时间：4` 内部字段。 |
| 5) 顺手/想用 | **2** | 登录、引导、底部 Tab、抽屉子页、灵感填词、快捷填词（点「今天还有什么安排？」→ 切到对话并填入输入框、不自动发）、设提醒、登出都顺；但首屏“简报没读到”+“我替你办成了”劝退；周报模板 raw 报错；材料入口还是固定 5 个；「先逛逛」被通知铃铛遮住中心；一次走查遇到 8 类 4xx；看板 81 条测试任务。 |
| 6) 材料像人写的 | **2** | 回复口吻多数像人话（复盘 449 字具体到“报价掉了链子”“产品评审准备反复做同一件事”；照护安排回复点出“五段…到店那三句最要紧，尤其是别让它自己从台子上跳”；整理/今天安排自然）。但核心材料请求「帮我写一份周报模板」直接回 raw 错误「没有可用来源：需要先有相关的任务、日程或记忆（或指定 projectId/taskId/sources）。」；`给带豆包去洗澡写本周周报` 产物叫「带豆包去洗澡.docx」（命名/标题不像周报）；提案 `生成一份提案文档` 只有 1 条来源+1 待补。before 未逐份下载阅读材料正文（after 会读）。 |

> 一票否决（S0/S1）在 before 明确触发（上表 1/2/4/5 等），故 before 不通过；这不是单纯的分数问题。

---

## 3. S0 / S1 / S2 清单（before；after 复验列在 §10）

> 说明：S0 = 数据错/串号/严重误导/无法完成；S1 = 明显测试味/大片模板/错误路由/死按钮/大面积待补充/假个性化/原始报错/数字矛盾。before 无 S0。ID 前缀 B=before，after 复验后的状态（已修/遗留）见 §10。

### 3.1 S1（before）

| ID | U/位置 | 现象（原文） | 证据 |
|---|---|---|---|
| B-S1-01 | U1-① Today 首屏/今日简报 | `GET /api/tomorrow/brief` → **404**；同 session `/api/tomorrow/briefs` → 200 且有内容（`morning: 今天 1 件事：带豆包去洗澡。慢慢来，不着急。`, `evening: 今天完成 0 件，还有 1 件未处理。`）。Today 首屏及「今日简报」卡显示「**今天的简报暂时没读到，稍后刷新再试。**」。同时 hero lede 写「**今天有 28 张卡片需要你知道**，压下的在下面留痕。」，首屏实际只见 1 张待办重点 + 1 条提醒，无批次流（`/api/tomorrow/feed/batches?limit=5` 404），任务页待处置 13 vs 可见 20 张任务卡。 | `shots/before/u1/10-today-390.png`；`user-walk-before.json` → `u1.today`、`apiSnapshots.u1_start`、`network.badResponses` |
| B-S1-02 | U1-① Today 重要发现 | 「我注意到：你刚记下一条重要发现：**我替你办成了：生成了文件《work-timeline.html》**，要不要展开看看？ 展开看看 / 现在不用」——助手动作/自夸被当“重要发现”。 | 同上截图；`u1.today.aboveFold` |
| B-S1-03 | U1-⑥ 照见 | 10 条发现里大量测试提问/元词：「你最近反复提到『**我是做什么工作的**』『**我平时爱喝什么**』『**我住在哪个城市**』『**我睡得好不好**』『**你好**』」「好久没听你提『**people**』/『**health**』/『**life**』了」「你对『被检索的记忆』的说法变过 17 次」「被检索的记忆 32 条」；「最近 7 天出现 225 次」。 | `shots/before/u1/sub-insight.png`；`u1.subpages.insight.text` |
| B-S1-04 | U1-⑤ 记忆/画像 | 画像：「身份与居住　你的姓名条目是 **GA26测试员**，职业是产品经理…」；facts 70 条包含「**GA26多轮测试，我的工位在 27 楼东侧**」「**验收任务a5be3a开会**」「**我替你办成了：任务《睡觉》已经完成**」「**我替你办成了：生成了文件《客户提案.docx》**」「**我是你的开发者…后端怎么调整**」「**你不希望演示文稿做成 11 页且每页留有很多空白**」「我下周三要交季度报告」（重复事实）；敏感命中 `GA26 / 验收 / 我替你办成了 / 生成了文件 / 开发者 / 交季度报告`。 | `shots/before/u1/50-memory-390.png`、`51-memory-390-full.png`；`u1.memory.*` |
| B-S1-05 | U1-④ 任务页/看板 | 重复/冲突：`交季度报告` ×2（`task-mxk957ci-w5p8`、`task-mxinpq7v-bqf2`）、`睡觉`+`睡觉提醒`、`一分钟后提醒我` ×3；测试任务：`开会（GA26评审）`、`GR2任务成功…交材料`、`喝水GR2`、`会议主题是GA26界面测试`、`验收任务…`。**看板**「待办 · 81」里大量 `回归测试·提交材料 / 回归测试·后天交材料 / 回归验证任务355817 / 回归验证任务355834` 等。列表 only「今天/逾期还能补 2、接下来 6、问一句 1、已过期/较早 11」=20 条，看板 81 条，两视图数字/内容不一致。 | `shots/before/u1/40-tasks-390.png`、`42-tasks-board.png`；`u1.tasks.cards / board.text` |
| B-S1-06 | U1-⑨ 动态/全景 | 动态页是通用 AI 资讯（36氪「AI摧毁数学一间屋，但数学还有一个宇宙」、少数派「派评｜近期值得关注的 App」、「从 iPhone Duo 到触摸屏 Mac…」等），但**全景能力列表**与抽屉都写「动态 · **按你的指示筛的资讯**」——标签与实际不符（假个性化）。 | `shots/before/u1/sub-activity.png`、`sub-system.png`；`u1.subpages.*` |
| B-S1-07 | U1-② 灵感 | before 仍是固定 6 条静态预设：「帮我记一件事 / 整理今天的安排 / 把这周复盘一下 / 给这件事列个待办计划 / 生成一份提案文档 / 把今天的安排做成可视化页」；无来源、无「换一批」、与账号数据无关（`inspirationRefresh.present=false`）；Today 快捷 4 条也是静态通用句。 | `shots/before/u1/20-chat-landing.png`；`u1.inspiration` |
| B-S1-08 | U1-③ 探针 `帮我写一份周报模板` | 回复=原始报错：「**没有可用来源：需要先有相关的任务、日程或记忆（或指定 projectId/taskId/sources）。**」（编排卡明确禁止的 raw 错）。 | `shots/before/u1/probe-weekly-template.png`；`probes[weekly-template]` |
| B-S1-09 | U1-④ 任务详情材料区 | 无「生成合适材料」主按钮/推荐；材料区仍是固定 5 模板按钮「提案 / 周报 / 评审 / 方案 / 可视化报告」；`hasGenerateAppropriate=false`、`matTemplates=[提案,周报,评审,方案,可视化报告]`。材料列表已有 4 份（`带豆包去洗澡.docx` 周报 7 来源/待补2、`带豆包去洗澡 · 照护安排.docx` 7 来源/待补0、`照护清单.docx` 8 来源/待补0、`带豆包去洗澡 · 周报.docx` 6 来源/待补2）。 | `shots/before/u1/43-task-detail.png`、`44-task-detail-full.png`；`u1.taskDetail` |
| B-S1-10 | U1-⑥ 通知中心 | 到点提醒里是验收测试数据：「**验收例程-到点提醒** / 例程验收：到点提醒你喝水 / 12月15日 00:02」「**验收提醒-通知中心** / 提前 5 分钟提醒… / 12月15日 00:00」。 | `shots/before/u1/62-notifications.png`；`u1.notifications` |
| B-S1-11 | U1-⑦ 全景·风险卡裸露内部字段 | 「值得留意的地方」直接显示「事项 的 **pendingCount** 为 25」「事项 的 **threshold** 为 5」「任务『plan-190fecb48d58b1be』 的 **createdAt** 为 2026-12-10T10:34:31.196Z」「任务『…』的 **disposition** 为 pending」「**当前时间：4**」——工程字段/内部 ID 直出给用户。 | `shots/before/u1/sub-system.png`；`u1.subpages.system.text` |
| B-S1-12 | U2-材料 `[混合态]` | 空账号 `生成一份提案文档` → 仍回 raw 报错「**没有可用来源：需要先有相关的任务、日程或记忆（或指定 projectId/taskId/sources）。**」（期望：短材料或至多 1 个澄清问题）。 | `shots/before/u2/turn-proposal-little-data.png`；`u2.turns` |
| B-S1-13 | U2-照见 `[混合态]` | 空账号仅 2 条事实，照见仍出「好久没听你提『**life**』了」+「最近常被提到 最近 7 天出现 1 次」×10（无标签/空名）；照见没有诚实空着。 | `shots/before/u2/sub-insight.png`；`u2.subpages.insight.text` |
| B-S1-14 | U2-我的 `[混合态]` | 复盘「本周复盘 2026-12-14 ~ 2026-12-20」显示「**0 条 记忆新增**」，但记忆页已有刚写入的 2 条（「你喜欢喝热美式，不加糖」「明天下午三点给妈妈打电话」，更新时间“刚刚”）→ 数字与记忆不一致（T1）。 | `shots/before/u2/60-mine-390.png` vs `50-memory-390.png`；`u2.mine.reviewCard`、`u2.memory.factItems` |
| B-S1-15 | U2-Today `[混合态]` | 「记一件事」写入记忆后，Today 仍显示「今天还没有卡片要给你」；随后首屏「重要发现」是「你刚记下一条重要发现：**你喜欢喝热美式，不加糖。，**要不要展开看看？」（偏好当“重要发现”+ 句号逗号叠用）。 | `shots/before/u2/30-today-after-390.png`；`u2.todayAfter.aboveFold` |
| B-S1-16 | U1-③ 可视化产物未进材料列表 | `把今天的安排做成可视化页` 回复生成 `work-timeline.html` 并给打开链接（`/api/generate/v1/artifacts/...?dl=1`），但 `GET /api/tomorrow/artifacts?limit=50`（20:46:48 取）的 8 条里没有 20:46:04 这条（最新为 20:46:31 的周报）→ 可视化未登记进材料列表/任务材料区（可追溯性缺口）。 | `probes[viz-today]`、`u1.artifactsAfterProbes` |

### 3.2 S2（before；不阻断但记录）

| ID | 位置 | 现象 | 证据 |
|---|---|---|---|
| B-S2-01 | 首次引导（U1 新设备 / U2） | 右上「先逛逛」按钮中心被通知铃铛 `ntf-entry` 盖住：`skipRect x=305,y=10,w=65,h=44`，`elementFromPoint(center)=ntf-entry`；Playwright 点中心超时，需点按钮左侧 10px 或走底部按钮。**不阻断**（点左侧/底部“这步先跳过/就这样→”均可）。 | `shots/before/u1/02-onboarding.png`；`u1.onboarding.initial` |
| B-S2-02 | 探针 `给带豆包去洗澡写本周周报` | 产物命名/标题为 `带豆包去洗澡.docx`（回复「已生成『带豆包去洗澡』：带豆包去洗澡.docx」），不是“本周周报”；模板 `weekly`、7 来源、待补 2。 | `probes[weekly-dog]`；`u1.artifactsAfterProbes` |
| B-S2-03 | U2 记一件事 `[混合态]` | 「帮我记一件事：明天下午三点给妈妈打电话」只写进记忆（facts=2、tasks=0、artifacts=0），Today 保持空；计划/承诺类句子未形成任务或提醒，Today 不随之更新。 | `u2.turns[remember-task]`；`u2.tasksApi` |
| B-S2-04 | U1 我的·本周复盘 | 复盘数字口径不清：页面显示「完成 0 / 涉及 6」「习惯打卡 0/应打 7」「日程 0 条」「记忆新增 9 条」；同时任务列表 20 条（今天/逾期 2、接下来 6…）、看板 81 条、记忆 70 条；文字里有「下周计划：待定（输入未提及下周安排）。」「每日明细只覆盖 12-14、12-15 两天，其余日期未提及。」等规则/机器腔。另 `GET /api/tomorrow/review` → 405（页面用的是另法，但 4xx 噪声）。 | `shots/before/u1/60-mine-390.png`；`u1.mine.reviewCard` |
| B-S2-05 | 4xx 噪声（基线） | `GET /api/tomorrow/brief` 404；`/api/tomorrow/feed/batches?limit=5` 404；`/api/tomorrow/habits` 404；`/api/tomorrow/goals` 404；`GET /api/tomorrow/review` 405；`POST /api/tomorrow/session` 403（每页都有）；before 还有 `/api/tomorrow/suggestions?surface=...` 404（A4 未接/混合态）。 | `network.badResponses`（按 URL/step 汇总） |
| B-S2-06 | 管理端 | beta05：`/admin` 200（「管理员：beta05」、账号总数 19、审计日志 2181）、`/admin/audit` 200、`/admin/params` **404**（未做）、`/manage.html` 200 但页面正文「管理接口未启用…」；`/admin` 首页触发 `GET /api/admin/users?pageSize=200` → 400。 | `u1.admin`；`shots/before/u3/admin-390.png` |
| B-S2-07 | 数据源页 | `/collect-sources.html` 列 14 个源（H5 可采集 8 / 演示 1 / 原生预留 5），未见 device/MCP「未接/0」的当前状态字样（仅分类与说明）；健康页诚实标「演示数据（非真实健康数据）」。 | `u1.collectSources`、`u1.healthMock`；`shots/before/u1/70-collect-sources.png`、`71-health-mock.png` |
| B-S2-08 | 登录/登出回跳 host | 登出后访问受保护页被 302 到 `http://localhost:3831/user-login.html?next=%2Ftomorrow.html`（本机 127.0.0.1 起的会话回跳 host 变 localhost；同机无碍，跨 host 部署需留意 cookie/回跳）。 | `u1.guardAfterLogout` |
| B-S2-09 | U2 灵感兜底文案 `[混合态]` | 因 suggestions 404，A4 新前端兜底显示「灵感｜**没连上数据 · 通用起步**」「没连上你的数据，先给几条通用起步（不是个性化推荐）」，3 条通用起步「先记一件今天想做的事 / 设个提醒 / 我还能做什么」——诚实且无越界句，但“没连上数据”偏工程腔。 | `u2.inspiration`；`shots/before/u2/20-chat-empty.png` |
| B-S2-10 | U2 照见/点子 | 照见空态仍出 `life` 噪声（已列 S1-13）；点子 2 条「设置凌晨时段的提醒静默」「记下此刻想做的事，白天再处理」基于当时 4 点时段，勉强相关；空账号 Today 简报仍「没读到」。 | `u2.subpages`、`u2.todayEmpty` |

---

## 4. U1 回访用户（beta05）完整旅程（before）

数据：副本；390×844；浅色；fresh context（无 localStorage → 引导按新设备出现）。

### 4.1 登录页 → 登录 → 引导

- 打开 `/user-login.html`：标题「Tomorrow · 登录」，默认密码面板可见（`#panelPwd`），账号 placeholder「手机号 / 邮箱」。截图 `shots/before/u1/00-login.png`。
- 填 `beta05` / `Tomorrow2026` 点「登录」→ 200 → `/tomorrow.html`；登录耗时 **12414 ms**（首请求冷启动较慢；复跑 5.4s）；无错误提示。
- 落地是首次引导「认识一下」（步骤 2/3；step 1 演示自动过去）：文案「认识一下，我该怎么叫你？…」+ 4 个身份 chip + 「就这样 →」「这步先跳过」；右上「先逛逛」中心被 `ntf-entry` 铃铛盖住（B-S2-01）。点「先逛逛」左侧 10px 成功跳过（`onboarding.hidden=true`）。截图 `shots/before/u1/02-onboarding.png`、`01-landing.png`。

### 4.2 Today 首屏（3 秒内看到什么）

`u1.today.aboveFold`（视口内文字，顺序）：
```
12 月 15 日 · 星期二 | 夜深了。 | 今日简报 | 今天的简报暂时没读到，稍后刷新再试。 | 查看 › | 展开这张重点 | 我注意到 | × | 你刚记下一条重要发现：我替你办成了：生成了文件《work-timeline.html》，要不要展开看看？ | 展开看看 | 现在不用 | 这个时候提醒你，合适吗？ | 合适 | 不合适 | 今日简报 | 今天 | 今日简报 | 一句话 | 三句 | 展开 | 今天的简报暂时没读到，稍后刷新再试。 | 早报与晚报
```
- 头部日期：**12 月 15 日 · 星期二**（业务日 Asia/Shanghai 正确）；问候「夜深了。」（04:45）。
- hero lede：「**今天有 28 张卡片需要你知道，压下的在下面留痕。**」——但首屏实际只有 1 张待办重点卡（「待办 · 报销单　今天记下待办：周五前交报销单」）+ 1 条「我注意到」提醒；批次流区域没有出现（`#todayBatches` 未显示；`/api/tomorrow/feed/batches?limit=5` 404）；`#tckToday` 只显示「展开这张重点」。**28 vs 实际可见 2**。
- 今日简报卡报错「今天的简报暂时没读到，稍后刷新再试。」（两次出现；`GET /api/tomorrow/brief` 404，而同 session `/api/tomorrow/briefs` 200 有 morning/evening 文案）。截图 `10-today-390.png`、`11-today-390-full.png`。
- 今日日程：「今天没有日程。」；实时组件（现在/接下来、今日进展）字段均为空（`#lwNextTitle` 等空）。
- 首屏卡片/数字对账：hero 28；任务页 20 卡（今天/逾期 2、接下来 6、问一句 1、已过期 11）；待处置 13（briefs/旧数据）；都不一致；没有“首卡=带豆包去洗澡”的批次卡，只有「待办·报销单」和「我替你办成了」提醒。
- 复跑 API：`/api/tomorrow/briefs` = `morning:"今天 1 件事：带豆包去洗澡。慢慢来，不着急。", evening:"今天完成 0 件，还有 1 件未处理。", generatedAt: 2026-12-14T20:45:41Z`；`/api/tomorrow/tasks?limit=100` items=50（>50 截断）；`/api/tomorrow/memory?scope=global` items=70；`/api/tomorrow/artifacts?limit=50` items=5→8。

### 4.3 对话页：灵感 / 快捷

- 打开对话 Tab：历史消息很多（beta05 回访）；底部「灵感」条：6 条固定预设（见 B-S1-07）；上方 chips：`今天还有什么安排？/ 帮我记一件事 / 帮我回消息`（「生成可视化页」此时不可见/被取代）；另有「我还能做什么」。
- 点灵感一条「帮我记一件事」→ 输入框=`帮我记一件事`、**不自动发送**（users 10→10），灵感自动收起；点灵感标题可收起/展开（aria-expanded false→true→false）。截图 `20-chat-landing.png`、`22-inspiration-picked.png`。
- 「换一批」不存在（before 基线）。
- Today 快捷「今天还有什么安排？」：点 → 切到对话 Tab，`#composerInput`=`今天还有什么安排？`，**不自动发送**（users 10→10）。截图 `23-today-quick-click.png`。（首次误判“无反应”是引导遮罩所致，已订正。）

### 4.4 必测提示词探针（11 条核心，UI 真发；before）

| 探针 | 耗时 | 回复（截取；全文见 evidence `probes[]`） | 判定（before） |
|---|---|---|---|
| 今天还有什么安排？ | 7161ms | 「今天清单上没有必须今天办完的事。 明天（16 日）有两件：交房租，还有交季度报告。 另外两件已经过期还能补：取快递（昨天截止的），还有给客户回电话。 要我提醒你今晚准备季度报告吗？」 | 基本 OK（但「交季度报告」是重复双条之一） |
| 把今天的安排做成可视化页 | 2915ms | 「已生成『今天的安排』：work-timeline.html（有 2 处待补充，已在产物里标出；可下载/打开查看）。」+ 卡「今天的安排 可视化页面 · 待补 2 处 打开 分享」 | 能生成（待补 2）；**未进 artifacts 列表**（B-S1-16）；未看页面正文 |
| 整理今天的安排 | 4891ms | 「今天（15 日）清单上没有必须今天办完的事。 明天两件有时限：交房租，还有交季度报告。 过了期还能补的：取快递、给客户回电话。 今天要办的话，先把季度报告收个尾，明天就不用赶。」 | OK（自然文字，无任务草案/无“确认建成任务”） |
| 把这周复盘一下 | 6838ms | 449 字：「这周（12月8-14）有几件事值得记下。一、报价掉了链子…二、产品评审准备在反复做同一件事…三、提案这边缺素材…四、文件工具碰到上限…五、记了几件要紧的事…下周要办的事…这周最该改的一条…」 | OK（像人话、具体；但引用了测试/工具上限等旧事件） |
| 生成一份提案文档 | 2900ms | 「已生成『提案文档』：提案文档.docx（有 1 处待补充…）」+ 卡「提案文档 · 待补 1 处 · 第 1 版 下载 分享」 | 能生成（1 来源、待补 1）；正文未读 |
| 给带豆包去洗澡写份给家人看的照护安排 | 9487ms | 「文档做好了：《带豆包去洗澡 · 照护安排.docx》…分五段：出门前、到店要交代的三句、接回来之后、家人要留意的两件、还没定的（钟点和店）。给家人看的话，到店那三句最要紧，尤其是别让它自己从台子上跳。」 | OK（7 来源、0 待补；正文未读） |
| 给带豆包去洗澡写本周周报 | 3649ms | 「已生成『带豆包去洗澡』：带豆包去洗澡.docx（有 2 处待补充…）」+ 卡「带豆包去洗澡 · 待补 2 处 · 第 1 版」 | 部分：产物名/标题不对（B-S2-02）；template=weekly、7 来源 |
| 帮我记一件事 | 2238ms | 「记什么？你直接说一句，我帮你记着。」 | OK（反问，无乱建任务） |
| 明天下午提醒我交方案 | 2919ms | 「已设提醒：明天 14:00 交方案。（12月16日（周三） 14:00）」+ 卡「交方案 12月16日 14:00 · 准点提醒 / 查看日程 删除 / ⏰ 交方案 明天 14:00 提醒你」 | OK（真建提醒，时间正确） |
| 帮我回消息 | 4295ms | 「回消息得先看到消息内容。把对方发来的那段贴出来，再说一句你想怎么答…我就照样写。」 | OK（合理澄清；未真正代拟） |
| 帮我写一份周报模板 | 2911ms | 「**没有可用来源：需要先有相关的任务、日程或记忆（或指定 projectId/taskId/sources）。**」 | **S1 fail**（raw 报错；B-S1-08） |

未在 before 覆盖（3831 被停 → connection refused；3 条均回「没连上回复服务：刚才出了点小状况，这轮没成。这条没成。 重试」）：`给这件事列个待办计划`、`帮我做一个可视化哎。`、`把客户提案改成给客户看的版本`（见 §9；after 补测）。

### 4.5 任务 / 看板 / 详情 / 材料

- 任务页（列表）：「今天 / 逾期还能补」2 条（睡觉、睡觉提醒）；「接下来」6 条（带豆包去洗澡、睡觉、公司年会（苏州金鸡湖）、交季度报告、一分钟后提醒我、交季度报告）；「问一句」1；「已过期 / 较早 · 11 条」折叠。共 20 卡。重复/测试见 B-S1-05。截图 `40-tasks-390.png`、`41-tasks-390-full.png`。
- 看板：`待办 · 81`，大量「回归测试·提交材料」「回归测试·后天交材料」「回归验证任务355817」「回归验证任务355834」「待办·跟王总开会」「提醒：明天下午三点」等 → 数字/内容与列表 20 条不一致；测试数据规模更夸张。截图 `42-tasks-board.png`。
- 打开「带豆包去洗澡」详情（`task-mxni1e6k-bjt1`）：执行状态「已完成」、到期 `12月19日 10:00`、处理状态「待处置」；「任务核对：结论：带豆包去洗澡 / 依据：未记录 / 还没把握的：当前未记录不确定项」；「相关记忆」许多条（含「验收任务a5be3a开会」等污染）；材料区 4 份（见 B-S1-09）+ 固定 5 模板按钮，无「生成合适材料」、无推荐。截图 `43-task-detail.png`、`44-task-detail-full.png`。
- 材料元数据（`/api/tomorrow/artifacts?limit=50`，20:46:48）：8 条——`带豆包去洗澡.docx`(weekly,7源,2待补) / `带豆包去洗澡 · 照护安排.docx`(7源,0待补) / `提案文档.docx`(proposal,1源,1待补) / `今天的安排 work-timeline.html`(timeline, 2源,1待补；19:51 旧) / `今天的安排`(19:48,1源,2待补) / `带豆包去洗澡 · 照护清单.docx`(8源,0待补) / `带豆包去洗澡 · 周报.docx`(6源,2待补) / `客户提案.docx`(5源,1待补)。**未见 20:46:04 新生成的「今天的安排」**（B-S1-16）。

### 4.6 记忆

- 画像（543 字符）原文摘录：「你的姓名条目是 **GA26测试员**，职业是产品经理，并已搬家到西安。你有一位父亲。」「你养了一只叫豆包的柯基，它很粘人；你还养了一只叫豆丁的橘猫，三岁了。你给『带豆包去洗澡』做过照护清单。」「…你说明自己是我的开发者并询问后端如何调整；**你不希望演示文稿做成 11 页且每页留有很多空白**。」「只根据下面的记忆写，你删改记忆后我会重写。」
- 「你一直在追的：你下周要进行产品评审，需要把准备工作拆成待办步骤（模型判定）」；主题计数：家人朋友 4 / 工作 29 / 学习成长 1 / 健康运动 6 / 饮食 4 / 出行旅行 1 / 居住生活 7 / 钱和消费 1 / 日程安排 4 / 其他 10 / 未归类 3；**70 条**。
- facts 摘录：`GA26多轮测试，我的工位在 27 楼东侧`、`验收任务a5be3a开会`、`我替你办成了：任务《睡觉》已经完成`、`我替你办成了：生成了文件《客户提案.docx》`、`我替你办成了：生成了文件《客户提案.docx》`（多条）、`我是说我后端怎么调整你才不会这样我是你的开发者`、`你不希望演示文稿做成11页且每页留有很多空白。`、`我下周三要交季度报告`、`GA26测试，我每周四晚上打羽毛球`、`喝水GR2任务成功…`、`喜欢喝美式不加糖` 等。
- 清理入口：只看到事实卡上的「删除 / 确定删除」；未见「清理测试内容/重建画像」入口（`cleanupEntries` 仅 `删除/确定删除`）。截图 `50-memory-390.png`、`51-memory-390-full.png`。
- 敏感命中（页面全文）：`GA26, 验收, 我替你办成了, 生成了文件, 开发者, 交季度报告`。

### 4.7 子页面（抽屉进入）

| 子页 | 看到什么（原文/摘要） | 判定；截图 `shots/before/u1/sub-*.png` |
|---|---|---|
| 照见 insight | 9 条测试提问/元词 +「被检索的记忆 32 条」+「最近 7 天出现 225 次」；底部「成长：还没有成长的记录…」 | **S1**（B-S1-03） |
| 点子 ideas | 本轮复走 1.8s 抓到 loading「正在按你的记忆和任务想点子…（模型生成，通常十几秒，慢一点别急）」；首轮基线 pass 曾见 8 条：把季度报告拆成可写的分节 / 做一张苏州年会出行小卡 / 把剩余任务排到明天 / 查好豆包洗澡的预约时段 / 备一份豆包自娱玩具清单 / 准备好豆包和小花分开喂食 / 记一条陪爸爸钓鱼的周末备忘（有真实依据，但混入“小花/猫”等旧数据）| 部分 OK；after 需等加载完成再读 |
| 动态 activity | 通用 AI 资讯 4+ 条（36氪/少数派）；系统页标签「按你的指示筛的资讯」与内容不符 | **S1**（B-S1-06） |
| 关系 relations | 核心：我妈（规则）、王丽（老婆·自动）；经常：张总、李总、老张（前同事·自动）、周工；列表短 | OK（但含测试关系？老张/周工待核） |
| 全景 system | 能力列表 13 项；「成因/四我/表现：还不够了解（只有 0 条记录）——先空着，不瞎猜」诚实；「值得留意的地方」裸露 `pendingCount/threshold/createdAt/disposition/当前时间：4` 等内部字段 | **S1**（B-S1-11） |
| 搜索 search | 「输入关键词，搜全部对话、任务、卡片和记忆。」空态 | OK（未实际搜） |
| 资源库 library | 「还没有收藏。在对话里长按一条消息选『收藏』，或在明天页的卡片上点『收藏』，就会存到这里。」 | OK 诚实空态 |
| 云端守护 guardian | 「云端电脑还在路上…还没连上云端…暂无心跳记录」+ 本地最近动态「主动开口·我注意到一条（2 分钟前）」 | OK 诚实（本地活动引用真实） |

### 4.8 我的 / 数据源 / 健康 / 管理 / 登出

- 我的：见 §3.2 B-S2-04（复盘数字：完成 0/涉及 6、习惯 0/应打 7、日程 0 条、记忆新增 9 条；正文有规则腔但整体可读）；「形象与外观 / 我的资料 / 我的画像 / 记忆偏好 / 用量与节奏 / 导出我的数据 / 数据源与采集 / 健康（演示） / 连接器与技能 / 通知与提醒（到点提醒·通知中心、提醒时机、允许推送…）/ 今天的日程（空）/ 新建日程 / 通用与更多 / 语音与形象 / 退出登录」均在。截图 `60-mine-390.png`、`61-mine-390-full.png`。
- 通知中心：见 B-S1-10（验收测试提醒）；「全部已读/关闭」可用。截图 `62-notifications.png`。
- 数据源 `/collect-sources.html`（200）：14 总计 / 8 可采集 / 1 演示 / 5 预留；H5 可采集：对话、记忆、任务、日历、文件、语音、设备（基础）、MCP；演示 1：健康（演示）；原生预留 5。**未见每个源的“当前状态/未接/0”**（仅类别与说明）。截图 `70-collect-sources.png`。
- 健康 `/health-mock.html`（200）：明确「演示数据：这里不是你的真实健康记录」；睡眠 7.1h / 步数 8080 / 静息心率 61.4 / 专注 166.8 分钟，每项带「演示数据（非真实健康数据）」。OK。截图 `71-health-mock.png`。
- 管理员 beta05：`/admin` 200（「管理员：beta05 / 用户管理 / 新建账号 / 审计日志 / 内测看数」；账号总数 19、审计日志 2181、管理员/已停用显示「…」）；`/admin/audit` 200；`/admin/params` 404；`/manage.html` 200 但正文「管理接口未启用，或暂时无法读取…」；`/admin` 触发 `/api/admin/users?pageSize=200` 400。截图 `u3/admin-390.png`。
- 登出：点「退出登录」→ `/user-login.html`（ok=true）；再访问 `/tomorrow.html` → 302 回 `user-login.html?next=%2Ftomorrow.html`（host localhost 见 B-S2-08）。截图 `90-after-logout.png`。

### 4.9 U4 多端/深浅/时区（**混合态**；20:48:36–20:49:16 采集）

- 768×900 / 1280×900：Today、对话、任务、记忆、我的五页 `scrollWidth == innerWidth`（无横向溢出）；截图 `shots/before/responsive/{768,1280}-{today,chat,tasks,memory,mine}.png`。未逐像素审所有错位（时间）。
- 深色（`emulateMedia colorScheme=dark`，390）：`data-theme=null`（跟随系统，body 背景 `rgb(0,0,0)`）；Today/对话/记忆截图 `responsive/390-dark-{today,chat,memory}.png`（未逐张审；after 会看）。
- 时区：Asia/Shanghai 与 America/Los_Angeles（浏览器本地 `Mon Dec 14 2026 12:49 GMT-0800`）打开 Today，`#heroDate` 均为「**12 月 15 日 · 星期二**」（一致；before 通过）。截图 `responsive/tz-la-today.png`。**注意**：此段是合并后前端+基线后端混合态；但日期一致是正面信号。
- 本轮 before 未在纯基线做深浅/响应式（因合并污染）；after 将重做并对照。

---

## 5. U2 全新用户（`walku2-1214204936-f626`，owner `own-a201e74f-678d-4b40-90c4-31a1d2cbcad2`）— **混合态**

- 离线 provision：仅写 `D:\r3tmp\run7\before-authn.sqlite`（`provisionAccount` 成功；密码随机不落盘；未碰生产）。新号登录 5108ms → `/tomorrow.html`。
- 首次引导：三步都走通（「就这样 →」→「都帮我盯着」→「开始使用 →」，全 playwright 点击，hidden=true）；截图 `u2/02-onboarding.png`。可跳过（先逛逛被铃铛遮中心 → B-S2-01）。
- Today 空态：hero「12 月 15 日 · 星期二 / 夜深了。」lede「**今天还没有卡片要给你，有新的我会放在这里。**」；无 beta05 标记（`markersFound: []`）；但「今日简报」仍「今天的简报暂时没读到，稍后刷新再试。」；「今日日程：今天没有日程。」；快捷变 3 条「先记一件今天想做的事 / 设个提醒 / 我还能做什么」+「更多：每天的记录、发现与资料、此刻情境、判断与回顾」。截图 `u2/10-today-empty-390.png`、`11-today-empty-390-full.png`。
- 灵感（A4 新前端+404 兜底）：见 B-S2-09；无「把今天的安排做成可视化页/整理今天的安排」等无依据句（`emptyAccountUnsupported: []`），3 条都标「通用起步」。截图 `u2/20-chat-empty.png`。
- 对话（4 轮 UI 真发）：
  1. `帮我记一件事` →「记什么？你直接说一句，我帮你记着。」（2494ms）
  2. `帮我记一件事：明天下午三点给妈妈打电话` →「好，记下了。 记忆已更新：明天下午三点给妈妈打电话 撤销」（2899ms）→ facts=2，**tasks=0**（B-S2-03）。
  3. `我喜欢喝热美式，不加糖` →「热美式，不加糖——这个我记着了。 记忆已更新：你喜欢喝热美式，不加糖。 撤销」（4237ms）→ 记忆页新增 2 条。
  4. `生成一份提案文档` → raw 报错（B-S1-12）；artifacts=0（2914ms）。
- 记忆：画像 65 字符「近期安排　你明天下午三点要给妈妈打电话。」；facts「饮食 你喜欢喝热美式，不加糖。」+「明天下午三点给妈妈打电话」；无他人/测试标记。截图 `u2/50-memory-390.png`。
- 任务：0 卡（空态）；Today 刷新后仍「今天还没有卡片…」，但首屏重要发现变成「你喜欢喝热美式，不加糖。，要不要展开看看？」（B-S1-15）。截图 `u2/30-today-after-390.png`、`u2/40-tasks-390.png`。
- 照见：见 B-S1-13（`life` 噪声）；点子 2 条（凌晨静默/记下想做的事）；我的复盘：见 B-S1-14（记忆新增 0 vs 2）；截图 `u2/sub-insight.png`、`sub-ideas.png`、`u2/60-mine-390.png`。
- 隔离快速检查：页面无 beta05 标记；`/api/tomorrow/export` 200，`tasks=0`，仅自己数据；`otherTaskId` 未取到（U1 与 U2 分文件跑）；无越权迹象（完整隔离留 V2）。
- U3 普通用户：`/admin` **403**（title「没有权限 · 管理后台」）、`/admin/audit` 403、`/admin/params` 404、`/manage.html` **200**（66638B HTML「管理」旧管理壳——普通用户仍能拿到页面壳，内容依赖管理 API）；UI 中无管理入口（`adminUIEntries: []`）。「普通 user 看不到/进不了管理端」：`/admin` 已 403 ✓；`/manage.html` 200 需 after 复核（是否诚实收口/无坏请求）。
- 登出：回 `/user-login.html`（ok=true）。
- U2 的 4xx：`brief` 404、`feed/batches` 404、`habits/goals` 404、`suggestions` 404（混合态）、`review` 405、`session` 403。

---

## 6. U3 普通用户 vs 管理员（before）

- 普通用户（U2）：见 §5 末（`/admin` 403、`/admin/audit` 403、`/admin/params` 404、`/manage.html` 200 壳；UI 无管理入口；无越权）。
- 管理员（beta05）：见 §4.8（`/admin` 200、`/admin/audit` 200、`/admin/params` 404 未做、`/manage.html` 200 但「管理接口未启用」、`/api/admin/users?pageSize=200` 400）。`/admin` 截图 `shots/before/u3/admin-390.png`（390 视口下后台为桌面布局，可见「Tomorrow 管理后台 / 管理员：beta05」）。
- 结论：before 管理端调参台（`/admin/params`）未上线；旧 `/manage.html` 仍存在但读口未启用；管理员账号可进后台，普通用户被 403。

---

## 7. U5 异常/诚实（before 仅偶得，未系统覆盖）

- 3 条 extra 探针遇到实例停止（`ERR_CONNECTION_REFUSED`）时，对话 UI 回「**没连上回复服务：刚才出了点小状况，这轮没成。这条没成。 重试**」——人话、无堆栈/英文 code，有「重试」按钮（正面；但不是标准断网/超时/无来源场景）。
- 无来源：`帮我写一份周报模板` / 空账号 `生成一份提案文档` 直接 raw 报错（S1，B-S1-08/B-S1-12）→ 属于“无来源”场景的失败。
- 未覆盖：真正断网、模型超时、旧快照冒充新数据、接口 500 的恢复流程（V1 时间/环境不允许；建议 V2/after 补）。

## 8. U6 实时性 / U7（未系统覆盖）

- 部分观察：生成的新材料立即可见于任务详情材料区（4 份→含刚生成的周报/照护安排）；提醒创建后卡片即时出现；记忆写入后画像更新；但“记一件事（承诺）”不改变 Today；Today 首屏依赖的 brief/批次接口 404。
- 未系统做注入/改任务/删记忆→刷新一致性（V2 负责）；不在此下结论。

---

## 9. 未覆盖 / 限制（before）

1. **污染**：§1.3（main 合并在 20:48:21 换了 public；U2/响应式/时区=混合态）。U1 核心段（20:45:09–20:48:00）为纯基线。
2. **extra 3 探针**（`给这件事列个待办计划`、`帮我做一个可视化哎。`、`把客户提案改成给客户看的版本`）before 未完成（3831 被停）；after 补测。
3. **材料正文** before 未逐份下载细读（只读元数据/回复）；after 会下载/预览并评“材料像人写的”。
4. 探索时点：`点子` 在复走中只抓到 loading（首轮基线 pass 曾见完整 8 条）；`搜索` 未实际输入；`关系` 未点详情；`通知` 只记录了列表；`voice`/`外观`/`导出`/`月报` 未深入；`U5` 异常注入未做；`U6` 注入未做（V2）。
5. `before` 的时区/深浅/响应式截图是混合态（仍记录了 768/1280 无横向溢出、深色系统跟随、CST/PST 日期一致）。
6. 登录耗时（12.4s 首次）可能受服务器刚重启/冷启动影响，非产品结论。
7. U2 隔离：仅做了“页面无他人标记 + export 仅自己”（未做 U1 task id 越权尝试，因为分文件跑未带 U1 卡片 ID）；完整隔离 V2。

---

## 10. after 复走（待 lead 就绪后追加）

> 待填：after 实例 URL/副本/时间、S0/S1/S2 复验表（B-S1-xx → FIXED/遗留/新发现）、6 项分数、before/after 对比、材料正文摘录、探针 14 条全表（含 extra 3）、未覆盖项。

---

## 11. 证据索引

- `evidence/user-walk-before.json`：U1（login/onboarding/today/inspiration/quick/11 probes/tasks/taskDetail/memory/subpages/mine/notifications/collectSources/healthMock/admin/logout/responsive/timezone、apiSnapshots、network）。
- `evidence/user-walk-before-u2.json`：U2（account/provision/login/onboarding/todayEmpty/inspiration/4 turns/api/todayAfter/tasks/memory/subpages/mine/isolation）、U3 normal。
- `evidence/user-walk-before-extra.json`：extra 3 探针（连接被拒；未覆盖证据）。
- 截图：
  - `shots/before/u1/`：`00-login*`、`02-onboarding`、`10/11-today`、`20/21/22/23-*`、`probe-<id>.png`×11、`40/41-tasks`、`42-tasks-board`、`43/44-task-detail`、`50/51-memory`、`sub-*.png`×8、`60/61-mine`、`62-notifications`、`70-collect-sources`、`71-health-mock`、`90-after-logout`。
  - `shots/before/u2/`：`00-login*`、`01-landing`、`02-onboarding`、`10/11-today-empty`、`20-chat-empty`、`turn-*.png`×4、`30/31-today-after`、`40-tasks`、`50-memory`、`sub-insight/ideas`、`60/61-mine`。
  - `shots/before/u3/`：`admin-390.png`。
  - `shots/before/responsive/`：`768-*`、`1280-*`、`390-dark-*`、`tz-la-today.png`。
- 说明：`user-walk-before*.json` 中的 `network.badResponses` 记录了全部 ≥400 响应（含重复轮询）；`requestFailures` 只在 extra 探针里出现（实例被停 `ERR_CONNECTION_REFUSED`）。
