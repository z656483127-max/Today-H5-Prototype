# R7.2「首屏授权」独立 QA 报告

- 日期：2026-12-15（Asia/Shanghai，凌晨；UTC 2026-12-14T17:4x–17:5x）
- QA：`r72-qa`（独立于 Lead 的测试脚本，自写 `qa-r72.cjs`）
- 被测部署：`D:\todaycap\wt-muse2\server-3803.js` + 当前已构建 `.next`（**未 rebuild**）；`/api/health?detail=1` 返回 `version=d6da97d`
- 隔离实例：`http://127.0.0.1:3852`（仅本 QA 使用；测试结束已停止）
- 数据：`D:\r3tmp\r72-qa\data`（`C:\todaycap\view-data` 的 831 文件完整拷贝）
- 认证：`D:\r3tmp\r72-qa\authn.sqlite`（`C:\todaycap\view-authn\authn.sqlite` 拷贝）；复用 beta05 生产会话 cookie（`%TEMP%\r4-lead-3803.txt`），session 预检 `ok:true, ownerId=own-29f1a908-8be1-4369-844e-5a1c565869ec`
- 浏览器：Microsoft Edge 159.0.4402.55（headless，Playwright；node v24.14.0），视口 390×844（主）/360×640/1280×900，locale zh-CN，TZ Asia/Shanghai
- 结果 JSON：`D:\todaycap\r72-agents\qa\result-qa.json`；首轮原始结果备份：`result-qa-full-run1.json`；运行日志：`qa-run.log`、`qa-rerun.log`
- 截图目录：`D:\todaycap\shots\r72-qa\`（41 张）

## 0. 结论

**R7.2 首屏授权功能在本轮被测构建 `d6da97d` 上整体 PASS，非阻塞。**
- 自动断言 **165 项：162 PASS / 3 FAIL**；**13 个浏览器用例全部 PASS**；3 个 FAIL 全部是同一个 API 边界问题：**天气接口缺失/空/只传 lat 时被 `Number(null/''/…)=0` 当作合法坐标返回 200**（P2，非阻塞）。
- 必验 1–7、9 全部 PASS；必验 8 的「匿名 401 / 登录 200 / 越界或 NaN 400 / `Cache-Control: private, no-store`」PASS，仅「缺参/空参应为 400」FAIL（见问题 P2-1）。
- `pageerror = 0`；非 2xx API 唯一为已知的 `403 POST /api/tomorrow/session`（既有问题，非 R7.2 引入，已单列）。
- 说明：Lead 在本次 QA 启动后告知又提交了 reviewer 修复（首屏 flex-start、通知/麦克风文案、切账号清理、天气缺参/门禁、缓存说明）；**本轮只对运行中的构建 `d6da97d` 负责，最新改动未由本 QA 复测**。其中天气缺参正是本报告 P2-1；若新构建已修，请按 `result-qa.json` 的 `api.weather_*` 断言复跑确认。

## 1. 逐项验收（对应任务必验 1–9）

| # | 必验项 | 结果 | 关键证据 |
|---|---|---|---|
| 1 | 新用户 fresh：首屏「先借我三样」；不点按钮时三类权限调用计数为 0；点每个按钮才计数变化 | **PASS** | T1：初始 `#obStepLabel=先借我三样`，正文含「都可跳过，不点也能用；系统授权只在你点的时候才弹」；`permCalls={geo:0,notify:0,mic:0}`；依次点 geo / 通知 / 麦克风后 `{geo:1,notify:1,mic:1}`（每点一项仅其自身 +1）；`permLog` 记录真实调用/结果。截图 `t1_01-fresh-no-grant-first-screen.png`、`t1_02-geo-denied.png`、`t1_03-notify-real-denied.png`、`t1_04-mic-denied-no-fake-ui.png` |
| 2 | 全跳过 / 继续不授权都能走完；不允许假回执 | **PASS** | T1：三权限均拒绝后点 `#obSkipPerms`（先逛逛·都不开也能用）→ 关闭引导、`S.onboarded=true`、`tm-onboarded.<owner>=1`、`tm-perm-seen.<owner>=1`、消息 20→22（真实开场白，无「都记下了」假回执）并进入主对话；刷新不再出现。T2b：首屏直接点右上 `#obSkipAll` → toast `好，有事随时找我`（**没有「都记下了」**），`S.name/identity/focus` 与进入前一致，消息 20→22；无权限调用。T2：不授权任何权限，点「继续 · 认识一下 →」走完整三步并正常完成。截图 `t1_05-after-skip-perms.png`、`t2b_01-after-topright-skip-all.png` |
| 3 | 拒绝 / 不支持显示「再试一次」/真实提示，不显示已开启；geo 允许→真实天气 `已定位`；mic 允许（fake 麦）→`已备好`；通知真实失败 / stub 成功如实记录 | **PASS** | **拒绝**（T1，无授权、无 fake-ui，仅带 fake 麦克风设备）：geo → `再试一次` +「没开位置也没关系，之后可在浏览器设置里允许；不耽误用。」；真实通知 → `再试一次` +「没开通知也没关系…」（`Notification.permission=denied`，requestPermission 结果 denied）；mic → `再试一次` +「没开麦克风也没关系…」（`permLog`: `NotAllowedError: Permission denied`）。三行均非「已定位/已开启/已备好」。**不支持**（T8，模拟移除 geo/mediaDevices/PushManager/serviceWorker）：三行均 `不支持` + `disabled=true`，提示分别为「这个浏览器没有定位；不耽误用。」「这个浏览器收不到推送通知；先在『我的 → 提醒与通知』里看说明，不耽误用。」「这个浏览器没有麦克风；打字一样用。」；调用仍全 0；可完成并刷新不再出现。**允许**（T4，grant geo/microphone/notifications + fake 麦 + 杭州 30.2741,120.1551）：geo → `已定位` + `4°C 小雨 · 只用于天气/出行`，`S.context.weather={ok:true,temp:4.3,text:'小雨'}`，`location={lat:30.27,lon:120.16}`，真实请求 `GET /api/tomorrow/weather?lat=30.27&lon=120.16` → 200；mic → `已备好` +「按住说话时不用再问」，`permissions.mic=granted`；**通知真实路径**（已授予通知权限、非 stub）：subscribing 真实失败 → `再试一次` +「通知没开成，稍后再试。 也可以到『我的 → 提醒与通知』里再试。」，`permissions.notify=failed`，`S.notify.enabled=false`，**未假绿**。**通知成功态**（T5，仅 stub）：`已开启` +「早报、到点提醒会推到你手机」，`permissions.notify=granted`，`S.notify={enabled:true,pushNow:true,pushBrief:true,pushRemind:true}`，`permCalls.notify=1`，serviceWorker register +1、pushManager.subscribe=1，`GET push/vapid` 200 + `POST /api/tomorrow/push`×2 200。**T5 为 stub 验证，不代表真实 Web Push 可达**。截图 `t8_01-unsupported-all-three.png`、`t4_01-geo-granted-weather.png`、`t4_02-notify-real-granted-outcome.png`、`t4_03-mic-granted.png`、`t5_01-notify-stub-enabled.png` |
| 4 | 新用户完整三步 →「都记下了」→「开始使用 →」→ 刷新不再出现 | **PASS** | T2（全程不授权，0 权限调用）：继续→`认识一下`（填 `QA小赵`、选 `上班族`，点选即时反馈「记下了——日程、会议和待回复我先看…」）→`先盯什么`（选「每天的安排」「重要的人」，按钮变 `就盯这些（2）→`，反馈「已为你调整为「每天的安排、重要的人」方向…」）→ 回执：`QA小赵，认识你了。 明天页先按「每天的安排、重要的人」给你排；按你上班族的日子分轻重；急的才找你，不急的攒到早上一起说。 ✦ 都记下了`；`#obEnter`「开始使用 →」→ 关闭引导，`S={onboarded:true,name:'QA小赵',identity:'上班族',focus:'每天的安排、重要的人'}`，`tm-onboarded`/`tm-perm-seen`=1，消息 20→23（`你好，QA小赵，我是 Tomorrow…` / `先帮我盯：每天的安排、重要的人` / `好，先帮你盯「…」，按你上班族的日子分轻重…`）；回执不含任何权限「已备好/已开启/已定位」字样。刷新后引导不出现、资料保留、无权限调用。截图 `t2_01`…`t2_06` |
| 5 | 首屏后中途刷新 → 直接「认识一下」，不重复权限 | **PASS** | T3：初始 `先借我三样`、0 调用；未点任何按钮直接重载 → 引导可见且 `#obStepLabel=认识一下`、`#obNameInput` 可见，无权限按钮（`perms` 全 null），`permissionsSeenAt` 已写入、`tm-perm-seen=1`，重载后 0 权限调用；继续跳过 who/focus → 回执按默认「工作上的事、每天的安排、重要的人」+「都记下了」，仍无权限字样；开始使用 → 重载后隐藏、无重复权限。截图 `t3_01-midrefresh-lands-on-identity.png`、`t3_02`…`t3_04` |
| 6 | 老用户只补看一次「开始使用 →」；继续 / 右上先逛逛都不新增聊天消息、不重走认识/盯什么；刷新不再出现；只有点 `#replayOnboarding` 才出现完整三步（继续→认识一下） | **PASS** | 老用户 = fresh context + init 注入 `tm-onboarded.<owner>=1`。**T6 继续**：初始仅有一屏，`#obPermNext=开始使用 →`，无「继续·认识一下」，无身份输入；`#chatBody .msg` 20→20（稳定计数）→关闭；`tm-perm-seen=1`、`S.onboarded=true`；0 权限调用；重载后引导不出现、消息仍 20。**T6b 右上「先逛逛」**：20→20，关闭、`permSeen=1`、重载隐藏。**T6c 底部「先逛逛·都不开也能用」**：20→20，关闭、`permSeen=1`、重载隐藏。**T6d 重看**：真实 UI 路径 `.tab[data-tab="mine"]` → `#mineMore`（更多设置，展开后 `#replayOnboarding` 才可见，308×56）→ 点击 `#replayOnboarding` → 引导显示 `先借我三样`、`#obPermNext=继续 · 认识一下 →`、三权限按钮重新出现、消息仍 20、0 权限调用；点继续 → `认识一下` + `#obNameInput` 可见。截图 `t6_01-existing-perm-only.png`、`t6_02-after-continue-home.png`、`t6_03-after-reload-hidden.png`、`t6_04-replay-explicit-step1.png`、`t6_05-replay-continue-identity.png`、`t6b_*.png`、`t6c_*.png` |
| 7 | 360×640、390×844、1280×900：无横向溢出；首屏底部按钮可见/可达；截图 | **PASS** | 三视口首屏均 `documentElement.scrollWidth == body.scrollWidth == innerWidth`：360/640/360、390/844/390、1280/900/1280，`wide=[]`，无横向溢出。`#obPermNext`、`#obSkipPerms`、`#obSkipAll` 初始即全部在视口内且 `elementFromPoint` 命中自身（`neededScroll=false`）；三个权限行滚动可达且命中；360×640 额外进入 step2/step3：`docSW=360`，底部 CTA 全部可达，0 权限调用。截图 `t7_360x640-step1-first-screen.png`、`t7_360x640-step2-identity.png`、`t7_360x640-step3-focus.png`、`t7_390x844-step1-first-screen.png`、`t7_1280x900-step1-first-screen.png` |
| 8 | weather API：匿名 401、登录 200、非法坐标 400、响应头 private/no-store | **部分 PASS / 1 项 FAIL（P2 非阻塞）** | 实测：匿名 `GET /api/tomorrow/weather?lat=30.27&lon=120.16` → **401** `authn.unauthorized`，`Cache-Control: private, no-store`；登录 → **200** `{ok:true,temp:4.3,text:"小雨",timezone:"Asia/Shanghai",cached:false}`，`Cache-Control: private, no-store`，`Vary: Cookie, x-tomorrow-owner, …`；`lat=999`、`lon=181`、`lat=abc`、`lat=NaN`、`lat=91` → **400** `{code:"weather.invalid_coords",message:"位置参数不对"}`，均带 `Cache-Control: private, no-store`；匿名+非法坐标 → **401**（先鉴权）。**FAIL**：`GET /api/tomorrow/weather`（无参数）、`?lat=&lon=`、`?lat=30.27`（缺 lon）→ **200** 且返回 `Etc/GMT` / `Africa/Algiers` 时区天气（24/4 被 `Number(null/''/undefined)` 成 0）。详见 P2-1 与 `result-qa.json.api` |
| 9 | pageerror=0；列出非 2xx API（已知 `/api/tomorrow/session` 403 单列） | **PASS** | 全部 13 个浏览器用例 `pageerror = 0`。非 2xx API 唯一：`403 POST /api/tomorrow/session`（全量运行 44 次；已知问题，单列，不阻塞 R7.2）。对应控制台 error 45 条 = 44 条该 403 资源加载失败 + 1 条 headless 真实通知路径的 `Chrome currently does not support the Push API in incognito mode`（T4 通知真实失败的环境提示，符合如实失败）；无 5xx API。网络 `requestfailed` 23 次均为 `net::ERR_ABORTED`（`/api/tomorrow/session`、页面导航/重载中断），非接口 5xx。 |

## 2. 用例与断言明细（`result-qa.json`）

| 用例 | 场景 | 断言 | 结果 | 截图 |
|---|---|---|---|---|
| `t1_fresh_no_grant_deny_and_skip` | 新用户 fresh；三个拒绝；底部全跳过；重载 | 31/31 | **PASS** | 6 张 `t1_*` |
| `t2_fresh_full_three_steps_no_grant` | 新用户不授权；完整三步填写；回执；进入；重载 | 20/20 | **PASS** | 6 张 `t2_*` |
| `t2b_fresh_skip_all_topright_no_fake_receipt` | 新用户首屏右上「先逛逛」全跳过；无假回执 | 7/7 | **PASS** | 2 张 `t2b_*` |
| `t3_mid_refresh_after_first_screen` | 首屏后未点按钮中途刷新 → 认识一下；完成；重载 | 10/10 | **PASS** | 4 张 `t3_*` |
| `t6_existing_once_and_replay` | 老用户只补看一次；继续不新增消息；重载隐藏；真实 UI 重看完整三步 | 15/15 | **PASS** | 5 张 `t6_*` |
| `t6b_existing_topright_skip` | 老用户右上先逛逛；不新增消息；重载隐藏 | 7/7 | **PASS** | 2 张 `t6b_*` |
| `t6c_existing_bottom_skip` | 老用户底部先逛逛·都不开也能用；不新增消息；重载隐藏 | 7/7 | **PASS** | 2 张 `t6c_*` |
| `t7_layout_360x640` | 360×640 首屏+step2+step3 布局/溢出/可达 | 9/9 | **PASS** | 3 张 `t7_360x640-*` |
| `t7_layout_390x844` | 390×844 首屏布局/溢出/可达 | 4/4 | **PASS** | 1 张 `t7_390x844-*` |
| `t7_layout_1280x900` | 1280×900 首屏布局/溢出/可达 | 4/4 | **PASS** | 1 张 `t7_1280x900-*` |
| `t8_unsupported_states` | geo/notify/mic 均「不支持」、disabled、真实提示、无调用、可完成、重载隐藏 | 9/9 | **PASS** | 2 张 `t8_*` |
| `t4_allow_geo_mic_notify_real` | 允许 geo（杭州→真实天气）、mic（fake 麦）、通知真实路径（已授权仍订阅失败，如实显示）；回执只含真实成功项；完成/重载 | 18/18 | **PASS** | 6 张 `t4_*` |
| `t5_notify_stub_success` | 通知成功态（stub SW/PushManager + 合成 endpoint；非真实投递） | 7/7 | **PASS** | 1 张 `t5_*` |
| `api`（17 项） | health、weather 鉴权/校验/响应头/缺失参数边界 | 14/17 | **3 FAIL**（均 P2-1） | — |

> 首轮运行（`result-qa-full-run1.json`）中 T1/T2/T2b 的 5 个失败为**测试脚本自身问题**，已修正测试方法后重跑（`qa-rerun.log`，36.7s）：① 3 个 orb 按钮有持续位移动画，Playwright 默认等待 `stable` 超时 → 改为 `click({force:true})`（真实事件仍落在按钮上，选中态/反馈/回执均验证）；② 开场白被插入聊天列表上部而非末尾，之前只检查最后 4 条 → 改为全量消息扫描 `greetingFound/onboardMsgs`；③ T2b 检查「focus 为回退初始值」时，实际上 beta05 服务端资料同步已有 `focus=工作上的事、每天的安排、重要的人`（进入前初始态即如此）→ 改为比较进入前后 `name/identity/focus` 未被跳过动作改写。**未修改任何产品代码。**

## 3. 问题清单

| 编号 | 严重度 | 阻塞？ | 位置 | 现象与证据 | 建议/现状 |
|---|---|---|---|---|---|
| P2-1 | P2（边界校验） | **不阻塞 R7.2** | `GET /api/tomorrow/weather`（`app/api/tomorrow/weather/route.js`） | 缺参/空参/只传 lat 时返回 200 并查询 (0,0)/(lat,0)：`?lat=&lon=`→`{ok:true,temp:27.9,text:"小雨",timezone:"Etc/GMT"}`；`?lat=30.27`→`{ok:true,temp:9.9,text:"阴",timezone:"Africa/Algiers"}`；无参→`Etc/GMT` 200。原因：`Number(null)/Number('')=0` 通过了 `Number.isFinite && 范围` 校验。已登录+缺失参数才有此行为；匿名仍 401。 | 建议对 `q.get('lat')==='' || q.get('lon')==='' || null` 先判空返回 400 `weather.invalid_coords`。**Lead 告知最新提交已修「天气缺参/门禁」；本 QA 运行于 d6da97d，未复测新构建，请以新 `.next` 复跑 `api.weather_*` 断言确认。** |
| P2-2 | P2（既有已知） | 不阻塞 | `POST /api/tomorrow/session` | 每次页面加载产生 1 次 `403`（26 次 API 记录/44 条控制台 error 汇总含重试），`requestfailed` 为 `ERR_ABORTED`；非 R7.2 引入，不影响本功能。 | 已在 QA 单列；沿用既往 known issue 跟踪。 |
| INFO-1 | 观察项（非缺陷） | 不阻塞 | 通知真实路径（headless） | 授予通知权限后真实 `serviceWorker.register('/sw.js')`→`pushManager.subscribe` 在 headless Edge 失败：`permissions.notify=failed`、按钮「再试一次」、提示「通知没开成，稍后再试…」；控制台 1 条 `Chrome currently does not support the Push API in incognito mode`。**UI 如实失败、无假绿**；T5 通过 stub 验证成功态 UI/落盘/接口（POST push 200×2）。 | 真实 Web Push 到达手机未由本轮验证；建议真机/非 headless 浏览器人工补验一次。 |
| INFO-2 | 观察项（文案/产品确认） | 不阻塞 | 第 3 步「先跳过，用默认的就行」 | T3 中点「先跳过，用默认的就行」→ 回执显示「都记下了」并明确写「明天页先按『工作上的事、每天的安排、重要的人』给你排」。这是按钮已声明「用默认的就行」后的默认组合，不算假回执。真正全跳过（首屏右上「先逛逛」/T2b、权限屏「都不开也能用」/T1）无「都记下了」，toast 为「好，有事随时找我」。 | 无需改动；如产品认为「跳过也显示都记下了」有歧义可再调文案。 |

**阻塞项：无（P0=0，P1=0）。** 唯一需跟进缺陷为 P2-1（本轮构建确认；Lead 称新代码已修，待新构建复测）。

## 4. 未覆盖 / 限制（如实声明）

1. **未覆盖 Lead 最新提交的修复内容**：本轮服务由运行中 `.next` 启动（`version=d6da97d`），未 rebuild；Lead 在收尾时告知的 flex-start、通知/麦克风文案、切账号清理、天气缺参/门禁、缓存说明等新改动**不在本报告验证范围**，需在新构建复测（尤其 P2-1、360×640 首屏布局与文案）。
2. **真实 Web Push 端到端投递**未覆盖（headless 无真实推送服务）；T5 成功态为 stub，真实路径仅验证到「如实失败」。
3. 真实手机/真实 GPS/真实麦克风未覆盖：geo 允许用 Playwright geolocation grant（杭州 30.2741,120.1551）；mic 允许用 fake 设备 + fake-ui；mic 拒绝用 fake 设备但**不带 fake-ui**；unsupported 用移除 API 模拟；未测 iPhone/Safari 分支与「添加到主屏幕」提示。
4. 未覆盖 320px 及更窄视口、横屏/矮屏（如 844×390）、暗色模式、其他语言/时区；未覆盖多账号切换清理（Lead 新改动）、退出登录与登录页联动。
5. 未做完整回归（主对话发送、语音、任务、记忆等）；本轮只测 R7.2 首屏授权及关联 weather/push/health API。
6. 「新用户/老用户」为同一 beta05 账号在隔离 context 中用 `tm-owner`、`tm-onboarded.<owner>` 注入模拟；服务端已有 20 条历史消息，所以聊天是否新增用稳定后的 `#chatBody .msg` 数量前后比较（老用户 20→20；新用户 20→22/23），并扫描全部消息文本核对开场白；未用真正注册的新账号（注册/开通可能影响基线，未在本轮范围）。
7. **测试数据安全处理**：QA 数据副本中的 `push-subscriptions.json` 在运行前清空 `subs/consents/pending/sent`（备份 `D:\r3tmp\r72-qa\push-subscriptions.orig-backup.json`），避免向真实订阅设备触发外发推送；T5 仅写入合成假 endpoint（非真实设备）。未触碰 3803/3850/生产数据与 `wt-muse2` 源文件；只写 `D:\todaycap\r72-agents\qa\`、`D:\todaycap\shots\r72-qa\`、`D:\r3tmp\r72-qa\`。

## 5. 复跑方式与证据索引

- 复跑（需 3852 隔离服）：`$env:QA_ONLY='api,t1,t2,t2b'` 可只跑部分并合并进既有 `result-qa.json`；不设 `QA_ONLY` 跑全量。脚本：`D:\todaycap\r72-agents\qa\qa-r72.cjs`。
- 隔离启动脚本：`D:\r3tmp\r72-qa\start-r72-qa.ps1`（端口 3852；数据 `D:\r3tmp\r72-qa\data`；authn `D:\r3tmp\r72-qa\authn.sqlite`；日志 `D:\r3tmp\r72-qa\server-out.log` / `server-err.log`；未复制/打印 key 到报告）。
- 逐条断言（165 项，含 detail）：`D:\todaycap\r72-agents\qa\result-qa.json` → `.checks[]`、`.summary.failedChecks`、`.cases.<name>.steps`、`.api`、`.net`。
- 首轮全量日志：`D:\todaycap\r72-agents\qa\qa-run.log`；修订重跑日志：`qa-rerun.log`；首轮 JSON：`result-qa-full-run1.json`；探针：`probe-result.json` / `probe2-result.json`。
- 关键截图（全部 41 张见 `D:\todaycap\shots\r72-qa\`）：
  - `t1_01-fresh-no-grant-first-screen.png`、`t1_02-geo-denied.png`、`t1_03-notify-real-denied.png`、`t1_04-mic-denied-no-fake-ui.png`、`t1_05-after-skip-perms.png`
  - `t2_04-receipt-all-recorded.png`、`t2_05-after-enter-home.png`、`t2_06-after-reload-hidden.png`
  - `t3_01-midrefresh-lands-on-identity.png`、`t3_03-receipt-skipfocus.png`
  - `t4_01-geo-granted-weather.png`、`t4_02-notify-real-granted-outcome.png`、`t4_03-mic-granted.png`、`t4_04-receipt-with-granted-bits.png`
  - `t5_01-notify-stub-enabled.png`
  - `t6_01-existing-perm-only.png`、`t6_03-after-reload-hidden.png`、`t6_04-replay-explicit-step1.png`、`t6_05-replay-continue-identity.png`
  - `t7_360x640-step1-first-screen.png`、`t7_360x640-step2-identity.png`、`t7_360x640-step3-focus.png`、`t7_390x844-step1-first-screen.png`、`t7_1280x900-step1-first-screen.png`
  - `t8_01-unsupported-all-three.png`、`t8_02-after-skip-reload.png`

## 6. 收尾

- 3852 测试服在报告写完/证据落盘后停止：本 QA 自己启动的 3852 进程为 PID 16204 → 22176；17:52 起有其他会话调用本 QA 的 `start-r72-qa.ps1` 重启了 3852（watchdog 日志：17:52:20 pid 12648、17:52:48 pid 9452、17:52:51 pid 12452；日志 `D:\r3tmp\r72-qa\watchdog-r72-test.log`），因此收尾时 3852 的监听 PID 为 12452，已按 Lead 指示停止该监听进程（`Get-NetTCPConnection -LocalPort 3852` 的 PID=12452）；此后 3852 无监听。本 QA 未触碰 3803（PID 17924 全程未变）；3850 在本 QA 停止动作之前已由他方停止（开始时为 2592）。另有一个未监听端口的同命令 node 进程 9452（17:52:45 由其他会话启动，非本 QA 启动），未处理。
