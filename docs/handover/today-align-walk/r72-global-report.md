# V1 · R7.2 测试区全局走查（3856 · wt-muse2 · final WIP build）

> 走查人：V1 独立 fresh-eyes（子 agent `v1-walk`）｜只读产品代码、不改产品；只对 3856 操作（新号只写 `D:\r3tmp\r72-global\authn.sqlite`）；不碰 3852/3803/3850。
> 实例：`http://127.0.0.1:3856`（pid 22984，17:59:08 重启到含 17:52 源码修复的新 build；data=`D:\r3tmp\r72-global\data` 克隆自 r72-qa；authn=`D:\r3tmp\r72-global\authn.sqlite`；beta05/Tomorrow2026；working key）。
> 时间：2026-12-15 09:55–10:08 Asia/Shanghai（UTC 01:55–02:08）。**walk 期间 3856 未再重启**（walker 17:59:05 起，health uptime=10 → 新 build；所有结论均取自新 build；旧 build 结果只保留标注）。
> 交付物：本报告；`qa-evidence/user-walk-r72.json`（1.22MB、34 步、14 条 U1 探针+4 条 U2 轮次全部真实模型成功）、`artifact-digest-r72.json`、`r72-artifacts/`（20 份下载+正文抽取）、`r72-run.log`、`r72-walker-summary.json`、`v1-onboarding-perms.json`（权限矩阵，含每步快照/请求/localStorage 上下文）；截图 `qa-shots/v1/walk/**`（79 张）+ `qa-shots/v1/onboarding/**`；`qa-shots/v1/live-insight.png`、`live-ideas.png`。
> 脚本：`D:\r3tmp\wt-ta-v1-walk\scripts\today-align\e2e\r72-onboarding-perms.cjs`（新）、`user-walk.cjs --phase r72`（适配新引导）。

---

## 0. 结论（TL;DR）

- **S0 = 0**（无崩溃/串号/数据丢失/严重误导）。
- **S1 = 6 项**（4 项新 build 实测 + 1 项 r72-qa 克隆数据测试残留 + 1 项旧数据遗留旧产物；详见 §2）：
  1. **S1-01 定位授权后「本地天气」不落到 Today**：只在引导行内显示 `-1°C 小雪`、写 localStorage `S.context.weather`；进 Today/首屏/其他页无任何天气；Mine 无位置查看/撤销入口。
  2. **S1-02 记忆画像正文泄露内部记忆 ID**：`我对你的了解` 656 字里 **25 处** `（m16）`、`（m24）`、`（m1、m16）`…`（m27）`（截图 `walk/u1/50-memory-390.png`）。
  3. **S1-03 周复盘出现测试残留「GA26 界面测试会」**（`probes.weekly-review`，`walk/u1/probe-weekly-review.png`；数据 `messages.json/proactive-shadow.json` 含 GA26 测试内容）。
  4. **S1-04 新 build organize-today 产物星期错**：`12月15日 · 今天的安排.docx` 第 2 行「**2026-12-15 周一**」（12-15 是**周二**；同文「明天（12-16 周三）」正确）。probe 直链 hash `zpIFZy2RRJ3a`。
  5. **S1-05 内部提案「这次要谈的三块」表格只有「报价」一行**（缺「案例」「交付周期」两行；`客户提案 · 12月18日.docx`，probe 直链 `GLp_nBibI_`）；文末「六、需要确认」3 问又在「需要你确认」重复 2 条。
  6. **S1-06（旧数据遗留）** 克隆数据自带旧产物 `带豆包去洗澡 · 照护清单.docx`（XG-ws77，03:09）写「约在 **12 月 19 日（周五）** 上午」→ 12-19 是**周六**；仍在任务材料里（第 1 版）。
- **S2 = 7 项**（§3）：768 任务页横向溢出仍在（**820/768**）· 客户版生成链保留内部口吻草稿同名文件 · 多份材料统一机器后缀「需你确认（来源里没有可核对的内容）」+ 周报模板回复称“表格”实为文字空位 · 登录/会话旧 4xx 少量 · 复盘数字/记忆 49 条来自 QA 数据未逐条对账 · 旧聊天历史含 QQ 文案「没有可用来源…projectId/taskId/sources」· 「通知」允许路径 headless 无法验证成功（环境限制）。
- **已验通过（新 build）**：onboarding 三权限 允许/拒绝/网络失败+重试/不支持/无设备 各路径文案诚实且不阻断；隐私=仅本机 `tomorrow.v1.<owner>.context.location`(两位小数 34.34,108.94) + `weather`，**唯一带坐标请求 = `/api/tomorrow/weather?lat=34.34&lon=108.94`**，不上传 profile/session，刷新不再弹；**「先逛逛」中心不再被铃铛遮**（`skipCenterElement=obSkipAll`，一次中心点击成功跳过，R7.1 D10 项在 3856 已消失）；Today/批次/首卡/brief 15=15=15/任务 19 卡/记忆无 fact-9046/通知空/照见主题名/动态诚实/全景人话/`。，`=0/U2 2=2/隔离/响应式 1280·深色·时区/14 探针全成功/20 artifacts 全部登记 unlisted=0/全部 `待补`=0。

---

## 1. 环境与取证说明

- **两次 build**：17:59:08 前 3856 是旧 build（我 17:56–17:57 的 `A-allow-all`/`B-deny-default`/`C-geo-weather-fail` 旧结果只作参考，已弃用于结论）。17:59:08 后新 build：**重跑** `a-allow-all`、`c-weather-fail`、`d-unsupported`、`p-privacy`、`b2-deny-mic`、`e-deny-all` 六个场景 + 完整 walker（`--phase r72 --mode all --probes all`，382.8s、34 步、pageerror 0、requestfailed 0、badResponses 17 次）。
- ⚠️ Windows 文件名大小写不敏感：新 build 的小写 `a-allow-all-*` 截图**覆盖**了旧 `A-allow-all-*` 同名文件（现为 17:59:35–47 新 build 图）；`B-deny-default-*` 截图仍是旧 build（新 build 拒绝路径请看 `e-deny-all-*` / `b2-deny-mic-*`）。证据 JSON 中 `A-allow-all`/`B-deny-default` 为旧 build 记录，`a-/c-/d-/p-/b2-/e-` 为新 build 记录。
- r72-qa 克隆数据：tasks 19（pending 15、testTasks 0、archiveCandidates []、无 GA26 任务）、facts 读口 49、artifacts 初始 1（照护清单）+ 克隆自带的若干旧产物；聊天历史/记忆含旧 QA 痕迹（见 S1-03/S2-04）。
- 新号（仅写 r72-global/authn.sqlite）：`a-allow-all`、`c-weather-fail`、`d-unsupported`、`p-privacy`、`b2-deny-mic`、`e-deny-all`、U2 `walku2-1215020417-0c23`（owner `own-1c8dbce5-f7c0-4481-9974-7f7c6f250984`）。

---

## 2. S1 清单（复现 / 证据 / 截图）

### S1-01（新 build）定位授权成功，但本地天气没有出现在 Today/首屏
- **复现**：新号登录 → 先借我三样 → 允许定位（Playwright geolocation 34.3416,108.9398）→ 行内 `已定位` + hint「**-1°C 小雪 · 只用于天气/出行**」→ 继续走完引导 → 进入 Today/首屏。
- **实测**：`#page-today` 全文 **无 `°C`/天气/小雪/温度**（`u1.today.weatherHits=[]`；walker 与 a-allow-all/p-privacy 同）；今天页只有 hero「12 月 15 日 · 星期二 / 早上好。」+ 批次；`我的` 也无位置/天气（`mine.hits=[]`）。天气只在 onboarding 行内提示里出现一次；之后 `S.context.weather={ok:true,temp:-1.3,text:"小雪",at}` 只落 localStorage；全站代码里 `context.weather` 仅被 onboarding 渲染使用（`tomorrow-chat.js` `obRenderPermRow/obGrantedBits`），Today 不读；`S.ref.weather` 是另一条参考数据链路（本题不是它）。
- **写入位置**：`localStorage['tomorrow.v1.<owner>'] → context.location{lat:34.34,lon:108.94,at}`、`context.weather{ok,temp:-1.3,text:"小雪",at}`、`context.permissions{geo:"granted"}`（`v1-onboarding-perms.json` 的 `a-allow-all/p-privacy.storage.context`）。
- **影响**：引导文案「先借我三样，**今天准一点**」「知道你在哪片：**天气**、出行、附近」「位置只用于本地天气」——用户让渡定位后，**在 Today 看不到任何本地天气**，授权价值未兑现；且无可见入口回看/撤销（见 S1-01 隐私补充）。若 WIP 设计是“先只存、后续接 Today”，建议引导文案降级为“先记下位置，本地天气稍后出现在今天页”，或补上 Today 天气位。
- **截图/证据**：`qa-shots/v1/onboarding/A-allow-all-02-geo.png`（新 build，行内 -1°C 小雪）、`.../A-allow-all-05-today.png`（Today 无天气）、`.../p-...-02-geo.png`；`v1-onboarding-perms.json` 场景 `a-allow-all`/`p-privacy`；`user-walk-r72.json` `u1.today.weatherHits=[]`。
- **隐私补充（实测）**：存本机 `context.location` 两位小数（34.34,108.94）+ `weather`；**唯一带坐标请求** `/api/tomorrow/weather?lat=34.34&lon=108.94`（107 个请求中仅此 1 个；无其他 lat/lon/location 请求；不写 profile/session）；刷新后不再弹引导（`tm-perm-seen.*`）；**应用内没有查看/清除/撤销位置入口**（Mine 全文无 位置/定位/天气/地区；只能去浏览器站点设置清，toast 说「之后在浏览器设置里随时改」）。→ 隐私最小化 ✓；“可撤销”仅浏览器层，建议补一句可发现的位置管理（或在引导里明说“删除站点数据即可”）。

### S1-02（新 build）记忆「我对你的了解」正文泄露内部记忆 ID（25 处）
- **复现**：beta05 登录 → 记忆页「我对你的了解」卡片。
- **实测**（`u1.memory.profileText` 656 字，`（m\d+）` 命中 **25** 处）：
  「你叫周远，做产品经理**（m16）**。你已经搬家到西安了**（m24）**，家里还有一位父亲**（m13）**。…你养了一只叫豆包的柯基犬，它很粘人**（m1、m16）**…豆丁…**（m3）**…B2…小林…3楼**（m19、m20、m21）**…一天三个会**（m14）**…**（m15）**…成都出差**（m23）**…年会**（m25）**…（m26）**…（m11）…（m12）…（m17）…（m9）…（m10）…（m8）…（m27）…（m22）…（m2）…（m18）…（m5）…（m4）…（m6）…（m7）…」
- **影响**：内部记忆编号直接暴露给用户，像调试串；且让本来温暖的画像变机器。R7.1（3844）画像无此问题 → **R7.2 新回归**（模型引用/渲染未清洗）。
- **截图**：`qa-shots/v1/walk/u1/50-memory-390.png`（清晰可见 (m16)…）；证据 `user-walk-r72.json` `u1.memory.profileText`。

### S1-03（新 build；数据 clone 测试残留）周复盘回复出现「GA26 界面测试会」
- **复现**：U1 beta05 → 对话发「把这周复盘一下」→ 回复（18.75s、386 字）：
  「上周（12月8–14）盘一下。 做成的事：周三协和复查去了；**周五上午十点 GA26 界面测试会**；周六、周日两天把产品评审那套材料做齐了——评审 PPT、材料文档、周报、Q4 产品评审，改过标题、加过风险与回应；周二出过一份上海天气和本地新闻的调研。周四晚上羽毛球照常。…」
- **证据**：`user-walk-r72.json` `probes[weekly-review].reply`；截图 `qa-shots/v1/walk/u1/probe-weekly-review.png`；数据 `D:\r3tmp\r72-global\data\messages.json`（58 处 GA26）、`proactive-shadow.json`（26 处「明早10点GA26界面测试…」）、`memory.json`（22 处）等（记忆页读口已过滤，命中仅 `交季度报告`；但周复盘模型读的史料仍含 GA26）。
- **影响**：测试味内容被当作“用户上周做成的事”说出来。**若 r72-qa 克隆数据只是 QA fixture**，属数据基线问题（换最终 curated 数据即消）；但作为“测试区当前状态”应报。建议 R7.2 最终数据按 R7.1 final3 同口径清理 messages/proactive-shadow；或周复盘对 test 标记过滤。

### S1-04（新 build）organize-today 生成的《12月15日 · 今天的安排.docx》星期错：`2026-12-15 周一`
- **复现**：U1 → 发「整理今天的安排」→ 回复「今天的安排文档：12月15日 · 今天的安排.docx…」→ 下载/打开该 docx（probe 直链 `zpIFZy2RRJ3a`）。
- **实测**（`r72-artifacts/zpIFZy2RRJ--12月15日 · 今天的安排.docx.txt`）：
  第1行 `12月15日 · 今天的安排`；第2行 **`2026-12-15 周一`**（2026-12-15 是**周二**）；第7行「明天（12-16 周三）」正确；其余 12-19 周六/12-20 周日/12-21 周一 正确。
- **影响**：材料头部星期错（R7.1 after2/after 的 A-S1-06 同类问题在新 build 回归）；用户看到“今天周一”与 Today 页「星期二」矛盾。**probe 回复与文件 hash 直连确认**（`probes.organize-today.links[0].href=…/zpIFZy2RRJ3a`）。
- **截图/证据**：`r72-artifacts/zpIFZy…txt`；`user-walk-r72.json` `probes.organize-today`（含 links）；`qa-shots/v1/walk/u1/probe-organize-today.png`。

### S1-05（新 build）内部提案「这次要谈的三块」表格只有「报价」一行；确认问题重复
- **复现**：U1 → 「生成一份提案文档」→ `客户提案 · 12月18日.docx`（probe 直链 `GLp_nBibI_`，561 字，02:00:29）。
- **实测**（`r72-artifacts/GLp_nBibI_--客户提案 · 12月18日.docx.txt` 第 3–6 行）：
  `一、这次要谈的三块 / | 部分 | 内容要点 | 现状 | / | 报价 | 项目、单价、数量、折扣口径 | 有底稿，尚未定稿 |`
  → 表只有**报价**一行；**缺「案例」「交付周期」两行**（下文二/三/四节有这两块文字）。另：第 20–23 行「六、需要确认」列 3 问，第 24–26 行「需要你确认」又重复 2 条（`这次要谈三块…`/`需研发给出排期…`）→ 重复。
- **影响**：内部提案首页的“三块总览表”名不副实（1/3 行）；R7.1 final 的同类问题（旧 build 表缺行）在 R7.2 新模板又出现 → 建议表格按三块补齐并去重“需要确认”。
- **证据**：`r72-artifacts/GLp_nBibI_…txt`；`probes.proposal-doc`；截图 `walk/u1/probe-proposal-doc.png`。

### S1-06（旧数据遗留，新 build 未重生）旧产物《照护清单》把 12 月 19 日写成「周五」
- **实测**：`r72-artifacts/XG-ws77qrH--带豆包去洗澡 · 照护清单.docx.txt`：「• 洗澡时间：约在 **12 月 19 日（周五）** 上午，具体到店时间自己定」×1（12-19 是**周六**）。该产物 createdAt `2026-12-14T19:09:05Z`（=03:09 CST，克隆数据自带；R7.1 时代），仍在 任务 `带豆包去洗澡` 的材料列表（第 1 版，5 来源）。
- **影响**：旧错件仍随数据带进测试区、用户可在任务材料里下载到星期错文档。若 r72-qa 旧数据仅临时 fixture，可在最终数据基线删除/重生成；但“测试区当前可见”应报。

---

## 3. S2 / 未覆盖清单

| ID | 级别 | 现象/证据 |
|---|---|---|
| S2-01 | S2 | **768×900 任务页横向溢出仍在**：`scrollWidth 820 / innerWidth 768`（52px；R7.1 是 813/768，变差 7px）；390 无、1280 无；根因同上轮：`.task-card` 固定 420px 两列 → 第二列 right=820（如「去超市买车厘子」「整理报价」卡）；截图 `qa-shots/v1/walk/responsive/768-tasks.png`。 |
| S2-02 | S2 | **客户版生成链保留同名“草稿版”**：`客户提案 · 提案文档.docx` 有 v1 (`tuxBuv-1b-`, 616 字「按你梳理的三块组织…具体数字和客户名由你补进来」)、v2 (`RpBWRwsT3S`, 616 字同口吻)、v3 (`oCK0r7Jy7H`, 460 字「致：张总」客户口径，0 待补/3 确认)。reply 直链 v3 ✓；但 artifacts 列表同名可下载 v1/v2 内部口吻稿（草稿）。建议中间稿不列/改名，避免用户拿错对外版。 |
| S2-03 | S2 | **材料文案**：① 多份「需要你确认」统一机器后缀「：需你确认（来源里没有可核对的内容）」（`今天的安排`3、`客户提案`2、`提案文档 v3`3、`照护安排`无后缀（3条独立确认✓）、`周报模板 v1`3、`待办计划`3、visual 等）；② `weekly-template` 回复称「每节都配了表格…文末三句自查」，实际 v1（链接件 `nPEm`，394 字）是**文字说明+空行**（无表格）；三句自查在。③ `周报模板 v2`（666 字，02:02:10 生成）内容更完整（六节）但非 reply 直链。④ `weekly-review` 部分措辞略长（386 字）。 |
| S2-04 | S2 数据 | **r72-qa 克隆数据的旧 QA 痕迹**：U1 聊天历史含「帮我写一份周报模板 / **没有可用来源：需要先有相关的任务、日程或记忆（或指定 projectId/taskId/sources）。**」等旧 QA 消息（`u1.onboarding.textAfter` 抓到聊天正文）；`我的` 复盘「记忆新增 11 条（12-15 有 8 条）」、facts 49（R7.1 为 45）均来自 QA 数据累积；建议换 final3 同口径数据复测。 |
| S2-05 | S2 旧项 | 4xx 剩 4 类（较 R7.1 的 6 类减少：**habits/goals 404 已消失**）：`POST /api/tomorrow/session` 403、`GET /api/tomorrow/review` 405、`/api/admin/users?pageSize=200` 400、U2 越权 task 404；页面 `pageerror=0`。D10 后置仍在：`/admin/params` 404、`/manage.html` 普通用户 200 壳、`/admin`·`/admin/audit` 200/普通用户 403、登出回跳 host localhost。 |
| S2-06 | S2 | 记忆页 49 条 facts 命中敏感仅 `交季度报告`（无 GA26/验收/「我替你办成了」）；但 **画像含 m 编号（S1-02）**；`我的` 复盘「记忆新增 11 条」vs 记忆 49 条未逐条对账（U2 2=2 已验）。 |
| S2-07 | S2/未覆盖 | **通知允许路径**：`grantPermissions(['notifications'])` 后点「开启通知」仍 `notify:"failed"`，反馈「通知没开成，稍后再试。也可以到「我的 → 通知与提醒」里再试。」（Mine 确有「通知与提醒」入口 ✓）；headless Chromium 无 push service，**真实浏览器 push 订阅成功/到达未验证**（非产品 fail，列环境限制）。 |
| — | 未覆盖 | 真实系统授权弹窗（headless 用 Playwright grant/deny 模拟）；天气 API 缺/空坐标→400（未登录 401，未带 session 验）；旧版本 hash 可下载性；语音真录/推送真发；U1 复盘数字逐条对账；仅 1 次独立走查。 |

---

## 4. 新改动①：onboarding「先借我三样」权限矩阵（新 build 实测）

引导文案（`--allow-all` landing 快照）：标题「先借我三样，今天准一点。」+「都可跳过，不点也能用；系统授权只在你点的时候才弹。」+「我顺手看到的：上午 9:59 · 电脑 · 浅色 · 在线 · 上海时间」+「不用授权 · 只看设备当下的样子 · 不上传通讯录/相册」+ 三行（位置／通知／麦克风）+「相册/文件不在这儿要——发材料时再选；通讯录、短信网页拿不到。位置只用于本地天气；麦克风只在你用语音输入时用，引导里不录音。」+ 主按钮「继续 · 认识一下 →」/「先逛逛 · 都不开也能用」。
U1（beta05 在 fresh context）出现完整三步首屏（先借我三样 → 认识一下 → 先盯什么）；**点顶部/底部「先逛逛」一次成功**（`skipCenterElement=obSkipAll`；`path:[#obSkipAll via playwright-center]`；`skipTopBlocked=null`，无 D10 铃铛遮挡）；未强制任何授权。U2 新号走完整链路（下一步→认识一下→先盯什么→#obAllFocus→#obEnter），未点任何权限也能完成。

| 场景（新 build，`v1-onboarding-perms.json`） | 操作 | 结果（按钮/hint/feedback/存储） |
|---|---|---|
| **a-allow-all**（geo/notify/mic 均授权；geo=34.3416,108.9398；fake mic） | 依次点三行 | **geo**：`已定位` +「**-1°C 小雪** · 只用于天气/出行」；请求 `/api/tomorrow/weather?lat=34.34&lon=108.94` 200 `{temp:-1.3,code:71,text:"小雪",cached:false}`；`context.location{lat:34.34,lon:108.94}`、`weather` ✓。**notify**：`再试一次`；fb「通知没开成，稍后再试。 也可以到「我的 → 通知与提醒」里再试。」；`permissions.notify="failed"`（headless 限制，见 S2-07）。**mic**：`已备好` +「用语音输入时不用再问」；`mic:"granted"` ✓。进入 Today 无天气（**S1-01**）。 |
| **e-deny-all**（默认拒绝；新 build） | 点 geo、notify | geo：`再试一次`，fb「**没开位置也没关系，之后可在浏览器设置里允许；不耽误用。**」；notify：`再试一次`，fb「没开通知也没关系，之后可在浏览器设置里允许；不耽误用。」；存储 `{geo:"denied",notify:"denied"}`；**0 个坐标请求**；继续可走、Today 正常；`afterReload onboardingVisible=false` ✓ |
| **c-weather-fail**（geo 允许但 `/api/tomorrow/weather` 网络中断） | 点 geo → 失败 → 放开路由再点「已定位」重试 | 第 1 次：`已定位`，hint「位置记住了 · 只用于天气/出行」，fb「**位置记住了，但天气暂时没取到；稍后再点一次「已定位」重试。**」（无栈/无错误码）；点同一按钮重试 → `已定位` +「-1°C 小雪 · 只用于天气/出行」=成功（`weather.ok=true`） ✓ |
| **d-unsupported**（无 geolocation / mediaDevices / Notification / PushManager / serviceWorker） | 点三行 | geo：`不支持`(disabled) +「这个浏览器没有定位；不耽误用。」；notify：`不支持`(disabled) +「这个浏览器收不到推送通知；先在「我的 → 通知与提醒」里看说明，不耽误用。」；mic：`不支持`(disabled) +「这个浏览器没有麦克风；打字一样用。」；`permissions={geo:unsupported,notify:unsupported,mic:unsupported}`；可继续 ✓ |
| **b2-deny-mic**（无 fake-ui，无麦克风设备/未授权） | 点 mic | `再试一次`；fb「**麦克风没试成，打字一样用；稍后再试。**」（`mic:"failed"`）；不阻断 ✓（真拒绝 NotAllowedError 文案「没开麦克风也没关系…」由代码路径覆盖，headless 未复现该分支） |
| **p-privacy**（仅 geo 允许） | 完成引导 → Today/Mine | `context.location{lat:34.34,lon:108.94,at}`、`weather`、`permissions{geo:granted}` 仅在 `localStorage['tomorrow.v1.<owner>']`；**107 个请求中仅 `/api/tomorrow/weather?lat=34.34&lon=108.94` 带坐标**（无 profile/session 上传）；刷新后 `tm-perm-seen.*` 生效不再弹；Mine 无位置项（`hits=[]`）→ 无应用内撤销；可继续用 ✓ |

**权限/引导结论**：拒绝/不支持/网络失败文案全部人话、可继续、不阻断；系统授权只在点按钮时触发（未点=无 prompt）；一次只看一次；`geo` 坐标两位小数且仅本机；**优化点=S1-01（天气未上 Today）、无应用内位置管理；S2-07 通知成功路径待真浏览器验**。

---

## 5. 新改动② + 既有 U1–U7 回归（新 build，3844 同款脚本 `--phase r72`）

### 5.1 已验通过
- **Today/批次/首卡**：hero「12 月 15 日 · 星期二 / 早上好。」；heroLede「今天有 1 张卡片需要你知道，最上面是「带豆包去洗澡」…」；brief「今天有 1 张卡片等你看，最上面是「带豆包去洗澡」。任务页还有 **15 件待处置**…（更新于 09:59）」；`#todayBatches` 4 slots：今天 1 张 **带豆包去洗澡** + 12/12 2 张（睡觉、公司年会）+ 12/11 1 张（产品评审会）；meta「更新于 09:59 · 共 4 张卡片」；aboveFold 先批次、**TCK 报销单不在顶部**；`。，` **0**；无“正在加载批次”。
- **计数同源**：brief 15 = hygiene `pending=15` = 任务页提示条「**待处置共 15 件 · 未结 16 件 · 已办/已归档 3 件**」（live check 实读）；任务 19 卡（2/5/6/6；2=睡觉·给客户回电话，5=带豆包·年会·季度报告·取快递·房租…）；`duplicateGroups 0 / conflictGroups 0 / testTasks 0 / testOpen 0 / archiveCandidates []`；无 GA26 任务、无验收/「我替你办成了」。
- **记忆**：fact 读口 49 条；敏感命中仅 `交季度报告`；**无 GA26/验收/我替你办成了/生成文件**；fact-9046 不显示；**画像 656 字——但含 m 编号（S1-02）**。**通知**：空「暂时没有到点提醒」。
- **照见**：1 条自然洞察「你最近反复提到『客户提案三块报价案例交付周期』」；「最近常被提到」主题名+次数（提醒我交方案 / 给带豆包去洗澡写周报 / 给这件事列个待办计划 / 给带豆包去洗澡写份给家人看的照护安排 / 把复盘一下，各 2 次）；无元词。**点子** 554 字 9 条（季度报告拆章节 / 产品评审待确认清单 / 老张异步沟通 / Rust 学习 / 豆包洗澡预约 / 年会苏州 / 周末钓鱼 / 周四复查缓冲 / 睡前咖啡因）——具体、无星期错；`点开照见/点子在 live check 复取到正文（`live-insight.png`/`live-ideas.png`）`。
- **动态**：头「AI 资讯（默认版块）· 可在「版块说明」里改主题」；列表为真实资讯流（2341 字）。**全景**：1,618 字，无 `pendingCount/threshold/createdAt/disposition/当前时间`；风险卡全人话（「待处置的事现在有 15 件」「你设的提醒线是 5 件」「『跟王总开会』还没处置 / 已经悬置 11 天」…）；动态 desc「AI 资讯 · 可在版块说明里改主题」。**关系** 85 字正常；**搜索**/***资源库**空态正常。
- **我的**：复盘 0% / 完成 0 涉及 4 / 习惯 0/7 / 日程 1 条 / **记忆新增 11 条**（12-14 3、12-15 8）；「卡在哪」「下周计划」有内容；`通知与提醒`、`重新看一遍引导` 入口存在（Mine 文本）；mine 1474 字。
- **任务详情/材料**：`带豆包去洗澡` 材料 5 条版本（本周周报 v2 7 来源/无待补；给家人的照护安排 v3 7 来源/无待补；本周周报 v1；照护安排 v2；照护清单 v1）；推荐形态「照护清单 / 行程时间线」；点击「生成合适材料」→ 3.1s 完成，新增 `visual-20261215020206-l11n.html`(12 源)+`周报模板 · 可复用版.docx` v2；**20 artifacts 全部登记（unlisted probe links=0）**；全部 20 份 `待补=0`（gaps：客户版 3=3 确认、其余 0）。
- **14 条探针**（全部成功，耗时 2.2–18.8s；回复全文见 `user-walk-r72.json` `probes[]`）：
  today-plan 183 字「今天没有卡在今天到期的事。最紧的是明天两件：季度报告明天（12-16）是交的最后一天…房租明天早上 09:00 前…给客户回电话已过期六天…」✓；viz-today→`visual-12-15-…015950-xmh8.html` ✓；organize→**S1-04**；weekly-review→**S1-03**（386 字）；proposal→**S1-05**；care-plan→`给家人的照护安排 v2`（3 确认/390 字/无待补）✓；weekly-dog→`本周周报 v1`（307 字/5 来源/0 待补；「12月19日（周六）」✓）✓；remember「记什么？」✓；remind-plan→「已设提醒：明天 14:00 交方案（12月16日（周三））」+卡 ✓；reply-message「回谁的消息？把原文贴过来…」✓；weekly-template→`周报模板 · 可复用版 v1`（394 字，五节文字+提示；**S2-03 表格措辞**）；todo-plan→`下周产品评审 · 准备待办计划 v2`（612 字；今日已无「系统附过文件」备注，R7.1 S2 项消失 ✓）；viz-typo→`visual-…020139-abjb.html` ✓；proposal-client-version→`客户提案 · 提案文档 v3`（460 字「致：张总」；0 待补/3 确认/0 空表）✓（v1/v2 草稿见 S2-02）。
- **U2 新号**（`walku2-1215020417-0c23`）：引导三步（未授权，直接下一步）→ 空态「还没有足够的你的数据 · 可以先从这几件开始」+3 通用起步；灵感 4 通用；4 轮全成功：`帮我记一件事`→「记什么？」；记「明天下午三点给妈妈打电话」→1 fact；`我喜欢喝热美式，不加糖`→54 字自然确认→fact 2；`生成一份提案文档`→**「先问 2 件事，答完我就动手（进度 1/2）」**（先问提案是什么/给谁，无 raw 错）。facts 2；画像「与家人的联系　你明天下午三点要给妈妈打电话。」；**复盘「记忆新增 2 条」= 实际 2 ✓**；**重要发现仅「明天下午三点给妈妈打电话。要不要展开看看？」（偏好热美式不出现、无 `。，`）**；照见空态干净；**点子空态干净「暂时没有有依据的点子…」无 402 原文/无星期错**；隔离：拿 U1 task→404 `demo.not_found`、export 仅自己 0 任务；`/admin` 403；登出 ok。
- **管理/权限**：`/admin` 200、`/admin/audit` 200、`/admin/params` 404、`/manage.html` 200；普通用户 `/admin`·`/admin/audit` 403；pageerror=0。
- **响应式/深浅/时区**：768：today/chat/memory/mine 无溢出；**tasks 820/768 溢出（S2-01）**；1280 五页无溢出；深色跟随（body rgb(0,0,0)）；LA 与 Asia/Shanghai hero 均「12 月 15 日 · 星期二」、brief 一致（15 件/带豆包/4 卡）。

### 5.2 未覆盖/备注
- 仅 1 次独立走查；模型回复慢（today-plan 11.6s、weekly-review 18.8s、care-plan 14.1s — 可接受非超时）。
- `我的` 复盘数字未逐条对账；r72-qa 数据 49 facts / 11 新增来自 QA 累积。
- 旧 build 的 A/B 只作参考；新 build 未重跑 `weekly-review` 之外的旧场景。
- 3856 的 data 已被本轮写入（20 artifacts、提醒「交方案」16日14:00、U2 两个账号等）——复测请重取干净副本。

---

## 6. 与 R7.1（3844 final）相比的回归/改善速览

- 改善：**「先逛逛」中心不再被铃铛遮**（新 build）；**habits/goals 404 消失**（4xx 6→4 类）；**「系统附过文件」备注在 todo-plan 消失**；U2 点子空态不再泄 402 原文（干净空态）；U2 提案澄清更细（2 问）。
- 回归/新问题：**S1-01 天气不上 Today**（新功能 WIP 落差）；**S1-02 画像 m 编号**；**S1-04 organize 文档 周一**；**S1-05 内部提案表缺 2 行**（同类旧问题回归）；**S1-03 GA26 测试残留**（数据 clone）；**S1-06 旧照护清单 周五**（旧数据）；S2-01 768 溢出 813→820 仍存（并略变差）。
- 仍正常：Today/15=15=15/记忆无 fact-9046/通知空/照见主题名/动态/全景/`。，`=0/U2 2=2/隔离/材料 0 待补/20 artifacts unlisted=0/14 探针全成。
