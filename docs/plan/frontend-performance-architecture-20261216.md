# 前端系统化性能与稳定性架构（2026-12-16）

> 目标：在不重写经典版、不丢现有功能的前提下，把首屏加载、稳定性、可扩展性和质量门禁做成体系。
> 本文是路线图 + 第一批落地记录；运行时数据来自 390×844、`classic-baseline`、本地预览代理（静态文件来自仓库，API 代理到线上 3803），比较基线为当前线上 `7579221c`。

## 1. 结论先行

- 首屏 JS 从 **1150.5KB → 891.1KB**（压到 ≤900KB 目标内）；脚本数 10→6；请求 101→90。
- FCP 616→540ms、LCP 1140→600ms、DCL 1787→119ms、load 2029→130ms；console/page error 0、失败请求 0。
- **CLS 保持 0.099（没有回退）**。曾试过把 chat 做成 defer：FCP 可到 368ms，但 `#tmInsp` 灵感面板/`#chatBody` 的 late layout 让 CLS 涨到 0.169，故本批保留 chat 分块但**在 main 后同步执行**；先保稳定，再在 Phase 2 修 CLS 后懒加载。
- 已建立静态性能预算门禁 `npm run perf:frontend` 并接入 CI。

## 2. 现状诊断

### 2.1 加载分层问题（第一批修复前）
- `classic-main` 577.4KB，其中 `tomorrow-chat.js` 374.8KB；延迟/异步组 194.6KB、early 84.8KB、tm-core 9.7KB、qa-card 23.8KB。
- TCK 的静态 module `/tck/today-tck.js` 在默认页（chat）也会加载，连带 `/tck/host.mjs`（219.2KB）等约 260KB；Today 不是默认页，属于首屏浪费。
- 总脚本 10 个、JS 解码 1150.5KB；CLS 0.099。
- 已有性能审计只做“记录”，缺少预算门禁；回归容易悄悄发生。

### 2.2 前后端未完全对齐（影响后续功能实现）
- `views/today` 已接入经典 Today；`views/tasks`、`views/memory`、`views/inbox` 只有后端路由，前端仍在走旧接口。
- `memory/about-me` 前端会调用，但后端当前为空壳（U9）。
- `/api/connectors` 是 fixture，消费方是归档的 React 页面；不是真实连接器。
- 旧 `authenticated-muse`、旧页面 `/manage.html`、旧 tasks/memory 逻辑仍在，后续优化要考虑“先删旧实现再迁移”，避免两套并存。

## 3. 架构原则（后续功能都必须遵守）

1. **首屏只放壳 + 当前页关键路径**；非当前页/非首屏能力按需加载，模块边界可被构建检查。
2. **先保布局稳定再追求 FCP**：延迟渲染不能造成可见元素大位移；CLS 预算目标 ≤0.1，后续目标 ≤0.05。
3. **分块加载必须有失败语义**：重试有上限、错误可观测、不阻断主页面；不允许一次网络抖动造成页面永久空白。
4. **旧实现只能先降级/按需，不能无限并存**：每迁移一个读口，就删旧路径或至少停止双写双读。
5. **预算进 CI**：首屏 JS/CSS、chunk 大小、静态标签数量在 CI 变红；运行时 FCP/LCP/CLS 用固定账号在发布前/发布后复测。
6. **不重写**：经典版保持渐进式增强；先加载分层/模块边界/门禁，再考虑大模块内部拆分。

## 4. 第一批已落地（2026-12-16）

| 项 | 改动 | 结果 |
|---|---|---|
| 模块边界 | `build-classic.mjs` 新增 `chat` 组（`tomorrow-chat.js` + acceptance/sidebar/live-widgets），main 只留 core/tasks/memory/today/misc/opening-hook；chat 分块紧跟 main 同步执行 | main 577.4→289.5KB；chat 288.2KB；为后续懒加载保留边界 |
| TCK 懒加载 | 移除 `/tck/today-tck.js` 静态 module；`tm-core` 提供 `__tmLoadTck()`（失败重试 1 次 + `tm:tck-load-failed` 事件）；`goTab('today')` / 初始 Today 触发 | 默认 chat 不加载 TCK/host；进入 Today 才加载，实测容器正常渲染、0 error |
| qa-card 顺序 | 保留独立同步标签，固定在 chat 分块之后（保持原顺序，不并入 bundle） | 行为不变，防止与 chat 初始化顺序错位 |
| 门禁 | 新增 `scripts/ops/frontend-perf-budget.mjs`（首屏 JS≤900KB、main/chat≤300KB、defer≤210KB、early≤100KB、core/qa≤32KB、CSS≤350KB、禁止静态 TCK、必须有懒加载入口）+ `npm run perf:frontend` + CI step | 当前通过；后续体积或分层回退会红 |

### 实测对比（本地预览代理，同账号/同视口/5s settle）

| 指标 | 线上 7579221c | 本批 891.1KB 构建 |
|---|---:|---:|
| 静态 JS 解码 | 1150.5KB | **891.1KB** |
| 静态 JS 传输 | 343.4KB | 259.8KB |
| 首屏脚本数 | 10 | 6 |
| 请求数 | 101 | 90 |
| DOM 节点 | 3557 | 3489 |
| FCP | 616ms | **540ms** |
| LCP | 1140ms | **600ms** |
| DCL / load | 1787 / 2029ms | **119 / 130ms** |
| CLS | 0.099 | **0.099** |
| console/page error | 0 / 0 | 0 / 0 |

> 说明：DCL/load 的大幅下降主要来自 TCK 懒加载（不再在首屏阻塞/争抢）；FCP 540ms 仍高于旧基线 356ms，下一阶段继续优化首屏样式/关键路径与聊天首屏渲染。

## 5. 后续路线（优先级）

### Phase 2 已落地（2026-12-16 第二轮）：CLS 根因修复
- 根因：`tomorrow-inspiration.js`（defer）在首屏后才把 `#tmInsp` 动态插到 `#chatBody`/`#composer` 之间；面板默认展开并由数据从 ~96px 撑到 ~294px，同时把 `#chatBody` 从 ~538px 压到 ~295px，形成 0.099~0.169 的布局位移。
- 修复：`tomorrow.html` 先渲染静态 `#tmInsp` 骨架（含 toggle/panel），`tomorrow-lite.css` 在 open 时预留 `min-height:256px`；inspiration 脚本复用已经存在的 DOM（不再二次插入），补齐 toggle 事件与持久化 open/closed 状态；静态骨架后立刻用内联脚本读取 `tomorrow.inspiration.v1`，关闭态在首帧就隐藏面板，避免“先开后关”的闪动。
- 效果（本地预览代理，线上后端，390×844）：CLS 稳定 **0.022**（≤0.05 目标）；FCP 多轮 324~392ms（首轮 356ms，已到旧基线 356ms 量级）；JS 仍 891.2KB / 6 个脚本 / 90 请求；DCL 123~140ms、load 139~158ms；console/page/failed = 0。
- LCP 多轮 572~1108ms（波动较大，与 API 返回/内容选取有关；后续用固定账号多轮中位数做发布门禁）。
- 修完 CLS 后重新试过 chat defer：FCP 544ms、CLS 0.022；相比当前 chat sync 无优势，故本批保持 chat 分块**同步**（后续若真正懒加载，以不牺牲 FCP/CLS 为前提）。
- 下一步优先 Phase 3（前后端读口/旧实现清理），chat 懒加载以实验数据为准，不为了“懒加载”而引入首屏空白/CLS 回退。

### Phase 2 后续：聊天真正懒加载（在 CLS/FCP 不回退前提下）
- CLS 已通过静态骨架 + 预留高度修复（见上）；下一步若做 chat 按需，需要先证明不牺牲 FCP/CLS。
- 默认 chat 页先用静态壳/骨架给出稳定首帧，再按 idle/首次交互加载 chat；失败重试 + 可观测事件；验收 FCP/LCP/CLS/console 与聊天交互回归。
- 同步评估把 `qa-card` 也改为延迟，但必须保留事件桥的初始化顺序或改为幂等懒挂载。

### Phase 3：删旧实现/对齐前后端读口
- 迁移 tasks/memory/inbox 到 `views/*` 或反向决定保留旧接口并删掉未使用读口；每项配 DOM==API 断言/E2E。
- U9 `about-me` 要么接真实数据，要么隐藏入口；`/api/connectors` 不能把 fixture 当真实连接展示。
- 清理 `authenticated-muse`、旧 `/manage.html`、重复的 todaySched/旧页面逻辑；给旧入口做重定向或明确下线。

### Phase 3a 已落地（2026-12-16 第三轮）：请求层去重 + 短缓存
- 浏览器抓包：首屏 83 个 fetch 资源中只有 67 个唯一 URL，重复主要来自 `brief/capacity/ask`（各 3 次）、`suggestions/feed/layout/tasks quality/calendar/memory/nomemory`（各 2 次）。
- `TomorrowAPI.get` 增加：同 URL 并发的 in-flight 合并 + **1.2s 成功结果短缓存**（失败不缓存、不缓存 disabled 路径）；写操作（post/patch/del）和 `tomorrow:data-changed` 事件立即清空并递增 epoch；缓存存克隆值，避免调用方修改污染缓存；旧 epoch 请求不污染新缓存。
- 效果：classic-baseline 总请求 **90→80**、总传输 1066→992KB、fetch 探测 **69 请求 / 62 唯一**（原 83 / 67），重复 URL 从 16 次降到 7 次；缓存探针验证 并发合并 +1、命中 +0、data-changed 失效 +1；FCP 348ms、LCP 616ms、CLS 0.022、JS 892.1KB、console/page/failed=0。
- 剩余重复（suggestions/feed/profile/nomemory/summary）来自 1.2s 之后的不同刷新源；后续优先在源模块做事件驱动刷新/共享状态，而不是继续加大 TTL。

### Phase 3b 已落地（2026-12-16 第四轮）：经典铃铛接入 views/inbox
- `public/tomorrow-notifications.js` 读取从 `/api/tomorrow/notifications` 切到 `GET /api/tomorrow/views/inbox?limit=50`（B1 只读视图真实被前端消费）；旧读口保留兜底（新视图异常/旧后端时自动回退）；标记已读写操作仍走原 `POST /api/tomorrow/notifications`。
- 浏览器实测：首屏只出现 `GET /api/tomorrow/views/inbox?limit=50`，不再发 GET `/api/tomorrow/notifications`；铃铛未读角标正常（2），console/page error=0。
- `ui-views.test` 增加静态接线断言防止以后只保留后端/未被消费。
- 待决策：`views/tasks`、`views/memory` 仍未被经典前端消费（旧接口继续承担读写）；下一步按页面评估接入或明确保留旧接口并标注读口用途，避免无限双轨。

### Phase 4a 已落地（2026-12-16 第五轮）：网络失败感知 + 脱敏诊断
- `TomorrowAPI` 记录网络/5xx 失败：20s 窗口内连续 2 次失败时显示底部不打断提示条“网络不稳，部分内容可能没更新；恢复后会自动刷新。”；任一真实成功（或 `online` 事件）自动隐藏并清零；缓存命中不假装网络恢复。
- `window.__tmDiag.snapshot()` 暴露 `{object:'frontend-diag', net:{failures,lastAt,lastPath,lastStatus}, banner}`；只记录脱敏 pathname（去 query）、状态和次数，不含 token/正文。
- 浏览器验证：注入 2 次网络失败 → banner 出现、failures=2；随后真实 GET 成功 → failures=0、banner 隐藏；`offline` 立即提示、`online` 恢复。
- 说明：失败请求在浏览器控制台仍会有 “Failed to load resource” 原生日志（非本代码的 console.error）；这属于浏览器行为，后续如需完全可观测可接统一上报端点。

### Phase 3c 已落地（2026-12-16 第六轮）：侧边实时组件接入 views/tasks + views/memory
- `public/tomorrow-live-widgets.js`（只读侧边组件）优先请求 `GET /api/tomorrow/views/tasks`（sections 展平为任务 items）与 `GET /api/tomorrow/views/memory`（facts 映射为 items）；旧 `/api/tomorrow/tasks?limit=50`、`/api/tomorrow/memory?scope=global` 保留兜底；主任务/记忆页读写链路不变。
- 浏览器实测（进入 Today）：请求出现 `views/tasks`、`views/memory`；实时组件正常渲染（“接下来 · 任务 / 今日进展 0 完成 / 1 新增记忆”）；console/page error 0。
- 至此 B1 只读视图 `views/today`（原）、`views/inbox`、`views/tasks`、`views/memory` 均已被经典前端真实消费（前两者为主链路，后两者为只读侧边组件）；主任务/记忆页仍走旧接口，后续如迁移需单独做读写分离与回归。

### Phase 4b 已落地（2026-12-16 第七轮）：剩余重复 GET 清零
- 根因：剩余 5 类重复不是缓存失效，而是多个模块绕过 `TomorrowAPI.get` 直接 `fetch`：
  - v4 `api()`（profile / conversations/nomemory 等 GET）；
  - chat `apiSend()` 的 GET 分支（feed 等）；
  - inspiration 的快捷取数 `tmnQuickFetch` / `tmnTipsFetch` / `loadQuickChips`（suggestions）；
  - memory-delete 的 `api()` GET（memory/summary 等）；
  - `POST /api/tomorrow/proactive/tick` 心跳清空 GET 缓存，导致刚取完的建议被再次请求。
- 修复：上述 GET 全部收口到 `TomorrowAPI.get`（保留无 API/旧后端 raw fallback）；`proactive/tick` 心跳不修改任务/记忆/建议数据，不再清 GET 缓存（其它写仍立即失效）。
- 浏览器实测（3s 窗口）：GET 请求 **63 个，重复 URL = 0**（此前 5 类重复）；console/page error=0；今天/记忆视图仍正常请求。

### Phase 3d 已落地（2026-12-16 第八轮）：U9 / 连接器不再“假装有数据”
- U9「关于我」：后端按设计返回空列表（accomplishments 未接真实汇总）；前端空态由“以后会记在这里”改为如实说明“这个栏目还没接入真实数据，暂时不能汇总；你的任务、文件和提醒不会因此受影响。”
- 连接器页（旧 `(shell)` 页面）：页头改为“演示数据（未接入真实连接器）”，增加 fixture 说明条，条目状态由“可连接”改为“仅演示”；`/api/connectors` 仍返回参考 fixture，真实连接器接入不在本轮范围。
- 目标：不把未实现能力展示成已完成；真实数据接入（U9 汇总/连接器）作为后续功能单独立项。

### 收尾部署（2026-12-16 第九轮）：c880407a 已上线
- 最终 CI：`49732863028` success（20m27s）；全量 p5 `4950/4949/0/1`。
- 预部署：数据 zip+DPAPI 密钥备份、`code-rollback` 旧代码备份、`-CheckOnly`、无 active override；回滚演练（临时数据 940 文件 + SQLite ok；旧代码 production 模式在 3804 启动，release 7579221、health 200）。
- 部署：`sync-muse2.ps1 -Full` 成功；`TOMORROW_BUILD_SHA=c880407a`、`BUILD_ID=ERwJJf_Dw22sDzyhh-qvr`、PID 21516、health 200；发布留痕/运行态开关/smoke（带会话 5/5）通过；`.env.local` 重新收紧 ACL。
- 迁移：work-artifacts 46 项中 43 项 revisionMarkdown 移入 revisionStore（43 文件，表内 0 残留，备份保留）。
- 部署后：classic baseline warm `JS=896.3KB(6)`、`FCP=304ms`、`LCP=524ms`、`DCL=108`、`load=127`、`CLS=0.022`、`requests=76`、errors 0；经典 live E2E 通过；管理台 E2E 34/34；公网旧 URL 当前 404。
- 详细收尾/缺口/回滚见 `docs/plan/收尾验收与系统性梳理-20261216.md`。

### Phase 4：请求层与稳定性
- 统一 `TomorrowAPI`：超时、Abort、幂等重试、错误映射、并发去重、缓存策略；关键 API 失败要有可见但不打断的降级提示。
- 错误/性能遥测：前端错误上报（脱敏）、慢请求/长任务、首屏指标；开发/预发可观测，生产按开关。
- 用 `requestIdleCallback`/`visibilitychange` 做非关键预取；离线/弱网时保持壳可用。

### Phase 5：资产与缓存
- CSS/HTML 关键路径：内联关键 CSS/首屏样式、减少阻塞样式、字体/图标策略；CSS 预算从 350KB 逐步下降。
- 静态资源 immutable 长缓存 + 内容哈希；服务端 gzip/Brotli 与 cpolar 链路实测；减少非关键请求。
- 可选：对主链模块内部做代码分割（chat 内的动态/语音/画像等子域），但以 Phase 2 的 CLS/懒加载方案稳定为前提。

### Phase 6：门禁与发布
- CI：现有静态预算 + 可选浏览器 perf step（固定账号/固定环境，允许噪声阈值）；E2E 增加 Today 懒加载、chat 渲染、失败重试、console/failed 0。
- 发布前/后各跑一次 `classic-baseline` 与后台 E2E；若预算/CLS 回退则阻断或回滚。
- 指标目标（基于本机/代理口径，后续定稿）：首屏 JS ≤900KB（继续压至 ≤800KB）、FCP ≤450ms、LCP ≤800ms、CLS ≤0.1、首屏请求 ≤80、console/failed=0。

## 6. 验收口径（本批）
- `node --test`：opening-hook 17/17、lite-ui 6/6、qa-card-static 3/3、today-tck 28/28。
- `node scripts/build-classic.mjs --check`、`node scripts/frontend-guard.mjs`、`npm run perf:frontend` 通过。
- 浏览器 smoke：默认 chat 不加载 `/tck/today-tck.js`；切 Today 后加载 `/tck/today-tck.js`+host 且 `#tckToday` 可见有内容；切回 chat composer/chatBody 正常；console/page error 0。
- 全量 p5 见本轮执行日志；不得新增 known 跳过。
