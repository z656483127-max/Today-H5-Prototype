# R7.2「首屏授权」独立代码/安全审阅

- 审阅对象：`D:\todaycap\wt-muse2`（只读；HEAD `d6da97d8` + 未提交 R7.2）
- 审阅快照：2026-12-14 17:44:15（随后 17:49:41 复核哈希未变）
- 快照哈希（前 16 位）：`tomorrow-chat.js 5821622898BC1067`、`tomorrow-memory.js 3394E94544C59615`、`tomorrow-core.css E9E4649C7AFF48F6`、`middleware.js 3E257BA12FAA723C`、`localWeather.js 6248C4A7E0D401A7`、`weather/route.js 42D39B52523BFF2D`、`fiveLayers.mjs 98A179E47F4A7D32`、`layer-review.json BDC9BCD29D661830`
- 快照/复现材料：同目录 `snapshot-r72.diff`、`snapshot-*.js`、`layout-check.mjs`、`layout-check2.mjs`、`layout-check-result.json`、`fixture-perm.html`、`localweather-check.mjs`
- 方式：逐行读 diff + 新文件 + 周围既有实现（core/memory/pushService/pushGuardian/ownerRead/capability/authn/user-login/html+css）；小范围只读 node 检查与 Playwright 布局实测。未采信实现者结论。未跑全量 p5/tsc/build，未碰 3803/3850/view-data/view-authn，未改主工作树（工作树期间被 lead 改过：`layer-review.json` 17:43 加入、`scripts/run-p5-lead-r72.cjs` 17:49 已删；本报告对上述哈希快照负责）。

---

## 结论（先看）

**存在 1 个阻塞上线的 P0（移动端首屏内容被裁切且无法滚回，新功能首屏在常见手机尺寸上读不全）**；另有 4 个 P1（通知/麦克风文案与真实能力不一致、切账号/重登后 `tm-perm-seen` 残留导致首屏授权被跳过、观测门禁关闭时天气永久失败却引导反复重试）。

**安全/越权侧未发现阻塞项**：天气路由走 `readForOwner`（owner 会话 + `SCOPED_APIS` 放行），不读/不写 owner 数据，不落盘坐标，外网 URL 固定；未发现自动触发系统授权弹窗的路径；通知“未确认成功不显示已开启”在单次操作内成立（重放/旧订阅场景见 P2-3）。

> 上线判定：**修掉 P0-1 后可上线；强烈建议同批修 P1-1～P1-4（都是小改动/文案改动）；P2 可后置**。若把“文案不得夸大能力”视为硬门槛，则 P1-1/P1-2 也按阻塞处理。若目标环境 `REAL_OBSERVATION_ENABLED≠1`，P1-4 升级为阻塞。

---

## P0（阻塞上线）

### P0-1 移动端首屏内容被 flex 居中裁切、顶部不可滚回（极常见手机尺寸读不到标题与说明）

- 位置：`public/tomorrow-core.css:795`（`.ob-body{flex:1;overflow-y:auto;display:flex;flex-direction:column;...}`）＋`public/tomorrow-core.css:1440`（`.ob-body{justify-content:center}`）＋新增内容 `public/js/tomorrow-chat.js:2086-2096`（气泡＋自动信息＋3 行权限＋反馈＋细则，比旧的演示首屏高很多）
- 问题：`.ob-body` 是 `overflow-y:auto` 的**纵向 flex 且 `justify-content:center`**。当内容高于可用高度时，flex 居中会把内容同时溢出到容器上方；`scrollTop` 最小为 0，**上溢部分永远无法滚到**。新增首屏内容显著变高，正好触发这个既有布局隐患。
- 实测（Playwright+Chromium，加载实际 `tomorrow-lite/tomorrow-core/css/tomorrow/night` CSS + 按 `tomorrow-chat.js:2086-2099` 原样克隆的 DOM；脚本 `layout-check.mjs`/`layout-check2.mjs`，结果 `layout-check-result.json`）：

| 视口 | `.ob-body` client/scroll | `.ob-scene` 顶部相对 body | 结果 |
| --- | --- | --- | --- |
| 375×667（iPhone SE/8 等） | 317 / 387 | **-56px** | 首条气泡 180–287，body 顶 226：标题「先借我三样，今天准一点。」整行在可视区外；`scrollTop=0`，`first.scrollIntoView({block:'start'})` 后首条仍在 180（滚不上去） |
| 360×640（常见 Android） | 290 / 391 | **-87px** | 首条气泡 141–251 vs body 顶 226：几乎整条气泡不可见且不可达 |
| 390×844（iPhone 12–14，`safe-t=47/safe-b=34`） | 421 / 474（点任一权限、出现反馈后） | **-39px** | 气泡 245–351 vs body 顶 273：标题被裁；反馈出现时布局整体上移，内容还会跳动约 33px |
| 320×568 | 218 / 405 | **-173px** | 气泡完全不可见；第三行麦克风按钮也在折叠线下（底部可下滚，顶部不可回滚） |
| 1280×800 | 450 / 455 | +9px | 桌面基本可容纳（仍差 5px，靠滚动） |

- 影响：首屏授权是新用户/老用户补看的**唯一第一屏**，375×667、360×640 等主力 H5 尺寸直接看不到核心文案；点权限后出现状态反馈时，在 390×844 刘海屏上也会把标题裁掉并造成整屏内容跳动，点击目标可能位移。属于核心功能在移动端的可用性缺陷。
- 建议（任一）：
  1. 首屏授权步骤给 `.ob-body` 加类改成 `justify-content:flex-start`；或全局把居中改为安全写法：去掉 `justify-content:center`，改 `.ob-scene{margin:auto 0}`（负剩余空间时 auto 归 0，不会上溢）；并给 `.ob-scene{flex:none}`。
  2. 或在第 1 步复用 `.compact` 缩小/隐藏舞台（`.ob-stage` 当前占 172px），减少高度压力。
  3. 修后用 375×667、360×640、390×844+safe-area、点任一权限出现反馈四种状态回归；反馈出现不得导致内容不可达。
- 备注：旧流程在第 3 步用了 `.compact` 才一屏放下；新首屏未做同等压缩，也未改居中规则。

---

## P1（上线前应修；均为小改动）

### P1-1 通知成功回执承诺「早报、到点提醒会推到你手机」，但“早报推送”没有发送实现，属于夸大能力

- 位置：
  - `public/js/tomorrow-chat.js:2091` 行内提示「早报、到点提醒能到你手机」；`1978-1980` 成功后「已开启 / 早报、到点提醒会推到你手机」；`1999` 收尾回执「通知已开（早报、到点提醒能到你手机）」
  - `public/js/tomorrow-memory.js:1053` 无条件写 `{enabled:true, pushNow:true, pushBrief:true, pushRemind:true}`；`1060-1061` 成功后 `message:"早报、到点提醒会推到你手机。"`
- 证据：全仓检索 `pushBrief|pushRemind` 的**非测试/非文档**读取方只有 `tomorrow-core.js`、`tomorrow-memory.js`、`tomorrow-chat.js`、`pushService.js` 自身；真正发送路径 `server/tomorrow/pushGuardian.js:325` 与 `app/api/tomorrow/push/route.js:68` 都只判断 `consent.enabled && consent.pushNow`。**没有任何代码读取 `pushBrief` 来发早报、也没有按 `pushRemind` 分流的发送器**；现有发送内容是任务到期/判断结果（`pushGuardian.js:456-460`）。另 helper 同时把 `pushNow` 设为 true（“判断结果到了就推”），文案却只提早报/到点提醒，实际推什么与承诺不一致。
- 影响：“已开启”是服务端 consent+订阅确认的（这部分不假），但紧跟着承诺的“早报会推到你手机”无实现；属于开关/回执说假话。旧的「我的→通知与提醒」开关本身已有同样夸大（`tomorrow.html:592-606`、`tomorrow-memory.js:585-589`，非本次引入），新首屏不应再放大它。
- 建议：先改文案为可兑现的表述，例如「通知已开启；到点提醒等会推到你手机（可在「我的 → 通知与提醒」里选推什么）」；若坚持提“早报”，需先落 `pushBrief` 的实际发送方/调度并测试。同时回执不要省略 `pushNow`（或把 `next` 只设用户实际看到的能力）。

### P1-2 麦克风文案与真实交互不一致：「按住说话」不存在；“只在按住说话时录、不保存”与实情不符

- 位置：`public/js/tomorrow-chat.js:2092`（「懒得打字时，按住说一句」）、`1987/1990/2000`（「按住说话时不用再问」）、`2095`（「声音只在按住说话时录，不保存、不打分。」）
- 证据：
  - 全仓 `按住` 只出现在本次新增的 5 行文案里，**没有任何“按住说话”的 UI/事件**。
  - 实际麦克风入口：`#micBtn` 是**点击开始/再点停止**的听写（`public/js/tomorrow-chat.js:887-912`，`micBtn.addEventListener("click"` 在 906 行附近；提示「说完再点一次麦克风」）；实时语音对话是 `data-voice-open` 按钮（`public/tomorrow.html:775,830,837`），使用 `getUserMedia` 持续采集（`tomorrow-chat.js:1470-1475`）；语音笔记也是点按录音/自动停顿（`tomorrow-memory.js:264-307`）。
  - 因此「只在按住说话时录」为假：打开实时语音会话期间是持续录音；「不保存」对 ASR/语音桥/voice notes 的服务端留存未经核实，不能作为首屏承诺；「按住说话时不用再问」指向一个不存在的操作。
  - 权限本身确实是 `getUserMedia({audio})` 成功后立即 `track.stop()`（`tomorrow-chat.js:2064-2066`），这一步干净；问题在文案。
- 建议：改为与实际入口一致的表述，例如「点麦克风时才会录：用于听写/语音对话，不用于打分；录音仅用于转写（是否留存按语音服务说明）」。若要保留“不保存”，需先核实 ASR/voice 桥/voice notes 的实际留存并给出证据；「按住」改为「点麦克风」。

### P1-3 切账号/清会话后 `tm-perm-seen.<owner>`（及 `tm-perm-seen._`）残留：重登或切回旧账号会跳过首屏授权，直接从「认识一下」开始

- 位置：
  - 新标记读取：`public/js/tomorrow-chat.js:1906-1915`（`tm-perm-seen.<TM_OWNER||"_">` / `S.context.permissionsSeenAt`）、`1848-1853`（已 seen 则 `obAskIdentity()`）、`5791-5795`
  - 仅补了退出登录这一处清理：`public/js/tomorrow-chat.js:2532-2535`（已含 `tm-perm-seen.<o>`、`tm-perm-seen._`）
  - **漏改 1**：`public/user-login.html:1600-1611` `onLoginSuccess` 换账号时只清 `tomorrow.v1.<prevOwner>`、`tm-onboarded.<prevOwner>`、layout/brief 等，**未清 `tm-perm-seen.<prevOwner>`**（也未清 `tm-perm-seen._`）
  - **漏改 2**：`public/authn.js:15-21` `clearOwnerCache()` 的 `exact` 集合（logout/会话失配/广播重载/`/authenticated-muse` 用）只清 `tomorrow.v1.<ownerId>`、`tm-onboarded.<ownerId>` 等，**未清 `tm-perm-seen.<ownerId>` 与 `tm-perm-seen._`**
- 复现链路：A 登录（tm-owner=A）→ 完成过 R7.2 引导（`tm-perm-seen.A=1`）→ 在 `/user-login.html` 切到 B（`tomorrow.v1.A`、`tm-onboarded.A` 被清，`tm-perm-seen.A` 留下）→ 切回 A：S/onboarded 均为空（按现有设计要重新走新用户引导），但 `obPermSeen()` 读到旧 `tm-perm-seen.A` 为真 → `obStart()` 直接 `obAskIdentity()`；**新用户三步的第一屏“先借我三样”被跳过，直接从第 2 步开始**。`authn.js` 清理（会话过期回登录、认证页退出）同理；若 `tm-owner` 缺失走 `_` key，跨账号共享 `_` 也一样残留。
- 影响：账号切换/重登（共享设备、换号）后首屏授权永久不出现，且用户看到一个从“第 2 步”开始的引导；与「新用户首屏=第1步」「每个账号只出现一次」不符。无数据/权限泄漏，但属真实状态机缺陷。
- 建议：把清理收敛为一个函数/同一份键清单：在 `user-login.html` 的 prevOwner 清理加 `"tm-perm-seen." + prevOwner`（或按前缀清所有 `tm-perm-seen.`）；在 `authn.js` 的 `exact` 加 `'tm-perm-seen.' + ownerId`、`'tm-perm-seen._'`（或按前缀）；补一条“切号→切回→首屏应重新出现（因为 S/onboarded 已被清）”的回归用例。

### P1-4 `REAL_OBSERVATION_ENABLED` 关闭时：门禁字段名写错（error/gateCode 变 undefined），路由把能力关闭伪装成普通失败，前端让用户「稍后再点」无限重试

- 位置：`server/tomorrow/localWeather.js:5-8`（返回 `{ok:false,error:'REAL_OBSERVATION disabled',gateCode:'capability_disabled'}`）vs `localWeather.js:19`（读取 `observation.reason` / `observation.code` → **均为 undefined**）；`app/api/tomorrow/weather/route.js:26-29`（所有失败统一映射 `{ok:false,code:'weather.unavailable',message:'天气没取到，稍后再试'}`，HTTP 200）；`public/js/tomorrow-chat.js:2019-2025`（失败一律提示「位置记住了，但天气暂时没取到；稍后再点一次…重试」）
- 实测（`localweather-check.mjs`，mock fetch，无出网）：`env` 未设时 `getWeatherAt` 返回 `{ok:false,temp:null,code:null,text:""}`，`typeof error=undefined`、`typeof gateCode=undefined`。
- 一致性核对：门禁**开启条件本身与 capability 一致**——`localWeather.js:6` 的 `process.env.REAL_OBSERVATION_ENABLED === '1'` 与 `server/ports/capability.js:11-12` 的 `enabled` 完全相同（`gate()` 也只多一个 `REAL_MODEL` 的 configured 分支）；但 L4 复制了门禁、错误对象字段不一致，且错误码/语义没有传到调用方。`docs/env-registry.json` 中该开关 `default=0、stage=beta`（内测清单记为 1）。若目标环境未显式置 1，则每次定位都成功、天气永远失败且文案让用户反复点。
- 建议：`localWeather.js:19` 改用 `observation.error` / `observation.gateCode`；`route.js` 对 `gateCode`/`capability_disabled` 返回 503 + 该 code；`obAskGeo` 识别后把该行置为不可重试并显示「本地天气暂未开放」，不要提示重试。上线前确认 `REAL_OBSERVATION_ENABLED=1` 且纳入发布环境核对；若能把它抽成共享契约（不新增 L4→L1 边）更好，避免两处 `=== '1'` 漂移。

---

## P2（可后置；建议尽快/后续清理）

| 编号 | 位置 | 问题 | 建议 |
| --- | --- | --- | --- |
| P2-1 | `public/js/tomorrow-memory.js:1031,1059,1070`；`public/tomorrow.html:579` | 失败提示写「我的 → **提醒与通知**」，页面实际分组标题是「**通知与提醒**」（全仓仅这几条新文案用错序），用户按提示找不到 | 统一改为「我的 → 通知与提醒」；顺手核对「重新看一遍引导」等 label |
| P2-2 | `public/js/tomorrow-memory.js:1043,1067-1072`；`public/js/tomorrow-chat.js:2037-2050` | VAPID 未配置/本地模式/iPhone 外不支持：helper 返回 `fail`→`reason:"failed"`，首屏行显示可点的「再试一次」；且 `TomorrowAPI.get` 遇 503 `push.unconfigured` 会在本会话缓存 disabled，再点也不发请求，永远失败、永远“再试一次” | 把 `unconfigured/local/unsupported` 映射为 `unsupported`（禁用行 + 一次性说明），不要叫用户重试；本地模式不发请求 |
| P2-3 | `public/js/tomorrow-chat.js:1978-1984,1993-2000,1959-1965` | 重看/重放时的假绿与陈旧数据：①「已开启」只查本地 `p.notify`+`S.notify`+`Notification.permission`，不查服务端订阅/`pushNow`；在「我的→通知与提醒」里取消订阅或关掉 pushNow 后重看，仍显示「已开启」，收尾回执还会说「通知已开」；②`obGrantedBits` 不查 `Notification.permission`；③天气只用上次缓存 `ctx.weather`，`at` 不校验，数天前的温度仍当当前显示；④geo 天气失败后重进只显示绿色「已定位」，无失败反馈，需自己点一下才重试 | 重看时以服务端 `?view=consent`+`subscribed`（或重新校验）为准；回执同口径；天气按 TTL 刷新或标「上次」；geo 行区分「已定位/天气未取到」并显示反馈 |
| P2-4 | `public/js/tomorrow-chat.js:1926-1938`；`app/api/tomorrow/weather/route.js:10-33`；`server/tomorrow/localWeather.js:27` | 隐私/透明度：①`obCollectBasics` 静默采集并落盘 `document.referrer` 主机名、`utm_source`/`from`、`lang`、`screenW` 等；页面只显示时间/设备/深浅/在线/时区，`ref/utm` 既未显示也非“设备当下的样子”，属同意首屏里的顺手归因采集；②`S.context.location`（2 位小数）无过期、无清除入口、天气成功后也不再使用，永久留在 localStorage；③路由注释/中间件称“不保存坐标”，但模块级 `cache` 的 key 就是 `"lat.toFixed(2),lon.toFixed(2)"`，TTL 只管新鲜度、过期不清除（最多约 65 条常驻进程内存）；④2 位小数坐标会发往第三方 `api.open-meteo.com` 且放在 GET query 里（可能进访问日志/代理日志/浏览器历史），页面未披露第三方天气源 | 删除 `ref/utm` 或明确展示/说明；location 设 TTL 或仅存天气结果；缓存 key 改哈希/不缓存坐标或过期即删；注释/文案改为“不落库，仅进程内短暂缓存取整坐标”；文案/隐私说明披露天气数据来自第三方；考虑 POST 或服务端不记录 query |
| P2-5 | `app/api/tomorrow/weather/route.js:15-20,31`；`server/tomorrow/localWeather.js:10,38` | 输入/健壮性：①缺省或空 `lat/lon` 时 `Number(null)/Number('')===0`，通过校验并按 `(0,0)` 查天气返回 200（`localweather-check.mjs` 已验证）；②WMO 码表不全（缺 56/57/66/67/75/77/85/86/96/99），实测 `weather_code:75`（大雪）→ `text:"多云"`，属错误信息；③400 响应未带 `session.headers`（无 `Cache-Control: private, no-store`/Vary）；④GET 不限流，`cache.size>64` 整表清空，登录用户可枚举坐标放大外呼 open-meteo（cache 抖动/配额消耗） | 校验原始字符串非空且为有限数字（`q.get('lat')` 有值再 Number）；补全 WMO 映射并对未知码给中性文案/不展示；400 也带 no-store/Vary；按 actor 加只读限流或按 cell 做 LRU、拒绝超频；缓存命中/失败不泄露内部细节 |
| P2-6 | `public/js/tomorrow-memory.js:1021-1078`（对比既有 `645-658`、`725-750`） | `__tmEnablePush` 未做既有通知代码的 owner/session 绑定：不取 `notifyPageOwner()`、不校验 `result.ownerId`、不检查切换期间 `visibility:hidden`；`/authenticated-muse` 页会注入 `authn.js` 并设 `data-auth-owner`，此时既有 `toggleNotify/checkPushChannel` 会丢弃旧账号回包，而新 helper 不会——切号/会话变化期间的迟到回调可能把 `next` 写入当前 `S.notify` 并显示「已开启」，订阅/consent 也落在新会话 actor 上（主静态页 `dataset.authOwner` 为空，既有代码同样防不住，属既有隐患但新 helper 连防护都没有）。另：`__tmEnablePush` 的同步段无 try/catch，`Notification.requestPermission()` 若同步抛错，`obAskNotify` 按钮会永远停在「请求中…」；第一次 POST 已把订阅/初始 consent 落库、第二次 consent POST 因锁竞争/429/断网失败时，UI 报失败但服务端可能已 enabled（假阴性） | 复用既有 owner/base/revision 守卫（开始时捕获 owner/base，回调里比对；页面切换态丢弃）；helper 入口同步段 try/catch 并返回失败对象；consent 失败后用 `GET ?view=consent` 对账一次，避免“UI 说没开、服务端已开” |
| P2-7 | `public/tomorrow-core.css:2443-2448`（34px 按钮、10.8/11.5px 文案）；`public/tomorrow-chat.js:2089-2095` | 可访问性/移动端：三个权限按钮实测只有 34px 高（同页 `.ob-skip-all`/`.ob-textlink` 为 44px，代码库其余规范要求 ≥44px 热区），提示/细则 10.8px、按钮 11.5px 偏小；`<small id=...>` 与按钮无 `aria-describedby`，`.onboarding` 无 `role="dialog"`/`aria-modal`/焦点管理/焦点陷阱（既有问题，但新首屏加了 3 个授权控件）；320×568 下麦克风行需滚动才露出按钮 | 按钮 `min-height:44px`、提示字号 ≥12px（正文 13–14）；按钮补 `aria-describedby`；补 dialog 语义/初始聚焦与焦点约束；小屏压缩舞台或收起细则 |
| P2-8 | 全仓测试/工具；`server/tomorrow/archtest/layer-review.json:2738-2744`；`scripts/dev/ui-shot.mjs:50-52`；`public/js/tomorrow-chat.js:1854-1888`；`public/tomorrow.html:12` | ①**没有为 R7.2 新增任何自动化测试**（路由鉴权/参数/门禁/缓存、首屏状态机、通知 helper 失败分支均无；p5 仍 4810 例）；②`layer-review.json` 是 `localWeather.js` 归层的必需项，却是 17:43 审阅期间才补入（不在 lead 最初列的改动文件里），若提交遗漏 `layerReview.test` 会因 `missing review` 红——必须随本次一起提交；③`ui-shot.mjs` 只 seed `tm-onboarded._`/`tm-onboarded.demo-operator`，未 seed `tm-perm-seen.*`，R7.2 后截图会被补看首屏盖住；④`obStart` 在 `return` 后仍保留旧演示整段死代码（1854-1888）与过期注释/HTML 头注释（`tomorrow.html:12` 仍写旧首屏演示）；⑤`obPermOnlyFinish`（`tomorrow-chat.js:1916-1925`）与老用户分支（`5796-5803`）未调用 `openReturnTab()`：老用户带着 `?tab=tasks|memory|mine` 首次进新版，补看结束/先逛逛后停在 chat，深链 tab 丢失（新用户 `obComplete:2337` 与 else 分支 `5806` 都有调用） | 补小测试：路由 401/400/503/200+gate+缓存、onboarding 状态矩阵（新/老/中途刷新/fromTaskLink/replay/切号）、helper 失败不改「已开启」；提交务必带 `layer-review.json`；`ui-shot` 加 seed `tm-perm-seen._`/按登录 owner seed 或先点「先逛逛」；删死代码/更新注释；老用户补看结束与 `obSkipAll` 时调用 `openReturnTab()`（并置空/保持与 `?tab` 语义一致） |

---

## 已核对且未发现问题的点（供对账，不代表实现者说法被采信）

1. **无自动触发系统权限的路径**（静态核对）：
   - `Notification.requestPermission` 仅在 `tomorrow-memory.js:1034`（`__tmEnablePush` 内），`__tmEnablePush` 全仓仅被 `tomorrow-chat.js:2042`（`obAskNotify`←`#obPermNotify` click）调用；`requestPermission` 在 click 同步栈内先于任何 await 发起（`TomorrowAPI.base()` 等均为同步）。
   - `navigator.geolocation.getCurrentPosition` 仅 `tomorrow-chat.js:2011`（`obAskGeo`←`#obPermGeo` click）。
   - `navigator.mediaDevices.getUserMedia` 新增仅 `tomorrow-chat.js:2064`（`obAskMic`←`#obPermMic` click），成功/失败都只 `track.stop()`，不保留流；既有 `micBtn`/`openVoice` 入口原本也是点击触发。
   - `obAskPermissions` 自动执行的只有 `obCollectBasics`（`userAgent/screen/Intl/referrer/URLSearchParams/onLine`，不触发权限提示）与 `obRenderPermRow`（只读 `Notification.permission`）；`obRenderPermRow` 不会请求权限。
   - `tomorrow.html:63` 的 `serviceWorker.register` 是既有页面加载行为，不弹授权。
2. **首屏只出现一次的状态机**（除 P1-3/P2-2 外）：`obMarkPermSeen` 在 `obAskPermissions` 展示即写（`tomorrow-chat.js:2079`）→ 中途关页/刷新也不会再自动出现；`obComplete:2290`、`obPermOnlyFinish:1920` 兜底；`obPermSeen` 双读 `tm-perm-seen.<owner>` 与 `S.context.permissionsSeenAt`（大 S 写失败时小 key 兜底，思路正确）；旧 `fromTaskLink` 分支不展示、不写死已看，下次正常访问补看；仅 `#replayOnboarding` 显式置 `obForcePerm=true` 且 `obPermOnly=false` 重看；新用户中途刷新走 `obStart()→obAskIdentity()` 不重复首屏；老用户补看无任何 `chatBody` 写入、不调用 `obComplete`、不动 `S.convs`/对话（`1916-1925`/`5796-5803`）。
3. **通知 helper**：复用 `TomorrowAPI.endpoints.pushVapid/pushSubscribe`（既有 `/api/tomorrow/push` + `/api/tomorrow/push/vapid`）、`/sw.js`、`urlBase64ToUint8Array`；service 端 `setConsent` 响应形状核对（`pushService.js:299-311` 返回 `{ok:true,enabled,pushNow,pushBrief,pushRemind,explicit,subscribed}` + route 包 `object:'push-consent',ownerId`），`memory.js:1057-1059` 四项全 true 才 `confirmed`，任一失败/拒绝/未授权/HTTP 非 2xx 都返回 `ok:false`→首屏 `p.notify="failed"/"denied"/"unsupported"`，不会显示「已开启」；`S.notify=next; save()` 只在确认后；`renderNotifySub` 状态与 `renderNotify` 同步。订阅失败、通知拒绝、不支持均不阻塞首屏继续。
4. **天气路由鉴权/越权**：`app/api/tomorrow/weather/route.js:13-35` 全部在 `readForOwner` 内（`ownerRead.js:88-100` → `ownerSession`：`verifyOwnerRequest` + `gateOwnerRequest` + 401/403 失败关闭）；`middleware.js:61` 已登记 `weather`，账号模式可用性门禁放行、登录保护仍生效；demo 模式仍需 `x-p5-session`；不接收 actor 做查询、不读/写任何 owner 表、不写文件、不落盘；无 IDOR/跨账号数据；响应仅含 `temp/code/text/timezone/cached` 与通用错误，不回显坐标；`Cache-Control: private, no-store` + `Vary` 由 `readForOwner` 加在成功/正常失败上（400 见 P2-5）。缓存 key 仅坐标、值仅天气，跨账号同格命中不泄露身份。
5. **定位→天气数据流**：仅点击后取位，坐标在客户端 `Math.round(*100)/100`（2 位小数，约 1.1km），服务端 URL 再 `toFixed(2)`，不传原精度；`enableHighAccuracy:false,timeout:10000,maximumAge:600000`；`AbortSignal.timeout(8000)` + 客户端 `TomorrowAPI.get` 10s abort；超时/网络/HTTP 非 2xx/坏 JSON/缺字段均返回 `ok:false`，不伪造温度（实测 http500/network reject/lat91/NaN 均 ok:false，不抛）；外网 URL 固定 `https://api.open-meteo.com/v1/forecast`（只拼数字坐标，无用户可控 host/path/headers，无密钥），未发现 SSRF/注入；服务端缓存 10min TTL、只缓存成功值。
6. **权限各自独立/不阻塞**：三个按钮互不等待，任一失败只改本行与 `p.<kind>`，不锁 CTA/「先逛逛」；拒绝/不支持/本地失败均可点「继续」「先逛逛」；`Next`/`Skip`/`#obSkipAll` 三出口在 new/old/replay 三模式下均有对应处理（老用户走 `obPermOnlyFinish`，新用户走 `obAskIdentity`/`obComplete`）。
7. **架构/既有测试影响**（只读实跑，非全量 p5）：
   - `node server/tomorrow/archtest/fiveLayers.mjs --target` → `原范围补图 20；完整运行时 31；核验 originalScope ≤ 40 + complete ≤ 56`（通过；新增 `localWeather.js` 登记 L4 无新增跨级边）。
   - `node --test server/tomorrow/archtest/layerReview.test.mjs` → 3/3 通过（依赖已加入的 `layer-review.json` 条目）。
   - `node --test server/tomorrow/archtest/fiveLayers.test.mjs` → 7/7 通过。
   - `node --test server/tomorrow/archtest/p0.test.mjs` → 3/3 通过。
   - `node --check` 四个 JS（chat/memory/localWeather/route）均 0。
   - `lib/sources.js`：`git diff --exit-code -- lib/sources.js` = 0、`git status` 无该文件 → **无净变化**，确认。
   - `scripts/run-p5-lead-r72.cjs` 曾为未跟踪文件，与官方 `run-p5.cjs` 仅差 `env: {...environment(), TZ:'Asia/Shanghai'}`；17:49 复核已删除，工作树干净（仅剩本报告 P2-8 所述必需文件）。本审阅未跑全量 p5，不评价 4810 绿本身。
8. **改动清单核对**：实际 dirty/untracked 为 `middleware.js`、`public/js/tomorrow-chat.js`、`public/js/tomorrow-memory.js`、`public/tomorrow-core.css`、`server/tomorrow/archtest/fiveLayers.mjs`、`server/tomorrow/archtest/layer-review.json`（审阅中补入、必需）、`app/api/tomorrow/weather/route.js`（新）、`server/tomorrow/localWeather.js`（新）；与 lead 描述相比多出 `layer-review.json`、少掉已还原的 `lib/sources.js`。`scripts/run-p5-lead-r72.cjs` 已清。

---

## 未覆盖 / 限制

- 按要求未跑全量 p5/tsc/build、未访问 3803/3850 或 view-data/view-authn；全量 p5 绿、生产环境开关值、真实 VAPID 配置/调度器是否开、iPhone 真机 PWA 推送、真实 open-meteo 出网/时延均未独立复验。
- 布局实测用 Playwright+Chromium 对**真实 CSS + 等价的静态 DOM 克隆**（`fixture-perm.html`）测量，不是运行整页应用；实际 `tavInner` 图片/字体有细微差异，但裁切方向与量级由 `.ob-body` 的 `justify-content:center` + 内容高度决定，375×667/360×640/390×844+safe-area+反馈 的结论稳健；建议真机或整页 e2e 再确认一次。
- 未逐一执行所有既有 mjs 测试（只跑了 archtest 三套 + layerReview 静态/小检查）；未审计与 R7.2 无关的既有通知开关夸大、既有 `_` key 清理、既有 `authn` 竞态，仅在与本次改动交叉处指出。
- 审阅期间主工作树被 lead 并发修改（`layer-review.json`、p5 脚本）；本报告行号/哈希以 17:44:15 快照为准，17:49:41 复核一致。

---

**结论：不可直接上线——先修 P0-1（移动端首屏裁切/不可滚回），同批修 P1-1～P1-4（通知与麦克风文案、切号标记清理、门禁关闭路径），其余 P2 可后置；安全/越权侧未发现阻塞项。**
