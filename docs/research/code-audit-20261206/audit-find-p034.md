# audit-find-p034 —— 交叉验证遗留待核项（①消息未落库 ③截图14/16同帧 ④禁令时间线）

- 时间：2026-12-06 19:02–19:10Z（北京 2026-12-07 03:02–03:10）
- 执行：agent-62（lead 指派深查）
- 输入：`xv-round-p034.md` + `p0-e2e-verify.md`；主仓 `Today-H5-Prototype`（HEAD 9f82646，工作树干净）；部署 `D:\chatgpt today验证路径\demo-acceptance`（非 git 仓）；实机 3803（PID 22944，公网 cpolar `34f35e6e.r16.cpolar.top`，beta05 登录实测）
- 方法：只读代码审查 + 只读数据核对 + curl/浏览器实测复现。**未改任何产品代码。** 复现"记住"消息时产生一次数据副作用，已按原始证据字节级还原并留备份（见 ①§4 事故记录）。

---

## ① 两条"记住"消息未落消息库 —— 定性：**写口旁路**（非存储路径问题、非读口问题）

**一句话结论**：前端意图路由在 `/api/chat` 之前拦截"记住："句式，直接 `POST /api/tomorrow/memory` 写记忆、本地渲染回复；消息库（messages.json / GET /api/tomorrow/messages）从未收到这两个轮次——**读口与存储完全一致，缺的是写入**。

### 1.1 复现步骤（实测，公网 beta05）

1. `POST /api/auth/login/password`（Origin=https://34f35e6e.r16.cpolar.top、X-Requested-With: fetch）→ 200，ownerId own-29f1a908…（与报告 §2.0 一致）。
2. 基线读取：`GET /api/tomorrow/messages?conversationId=main` → highWatermark=95，seq85（ts 2026-12-06T14:22:13.063Z）之后紧接 seq86（ts 18:34:47.253Z 买牛奶）——18:33:35/18:34:10 两轮不存在。
3. 浏览器（375×812，公网）对话输入框发 **"记住：审计复现测试-我住在测试市"** → 回复出现："记下了：「审计复现测试-我住在测试市」。已进记忆页，标了来源（你说的 · 未核实），版本 v1。"。
4. 浏览器网络日志（本次会话全部请求）：该轮**仅 `POST /api/tomorrow/memory` → 200**，随后 `GET memory?scope=global` 刷新；**全程无 `POST /api/chat`**。
5. 复查：`GET messages` highWatermark **仍=95**（无新消息）；`GET memory?scope=global` 出现 fact-a868e24d，`source="对话 · 你说的"`（前端直写参数字面值）、createdAt=19:04:04.230Z。
6. 复现即证：同一 UI、同一分钟，走 chat 的轮（买牛奶/取消面试/减肥）全部落盘，走"记住"旁路的轮不落盘。

### 1.2 代码证据（主仓 == 部署端）

- `public/tomorrow.html` L11462–11464 `memoryIntent()`：`/^(?:请|麻烦)?(?:帮我)?(?:记住|记一下|记一件事|记录一下)[：:，,\s]*([\s\S]*)$/` → `{kind:"fact", fact:…}`。
- L11485–11492 `serverRespond()`：`var mi = memoryIntent(text); if(mi){ return doMemoryIntent(mi); }` —— 在 wantsPlan/chatTurn 之前**旁路**。
- L11607–11615 `doMemoryIntent()`：`apiSend("POST","/api/tomorrow/memory",{ text: mi.fact, scope:"global", source:"对话 · 你说的" })`；回复为本地模板 L11613："记下了：「…」。已进记忆页，标了来源（你说的 · 未核实），版本 v1。"——与截图 13/15 回复逐字吻合。
- 服务端消息写口正常：`server/tomorrow/messageStore.js` L18–19（STORE_DATA_DIR/messages.json）、`chat/turn.js` L25/L49-51（openChatTurn 即 append user、saveReply 即 append assistant）——/api/chat 的落盘链路完好，只是这轮从未到达。
- **部署端一致性**：带 beta05 会话 GET 公网 `/tomorrow.html` = 819897 B，与主仓 `public/tomorrow.html` 同字节数，含 `doMemoryIntent`/`function memoryIntent`——线上跑的正是这段旁路代码（此前无会话的裸 GET 只返回登录壳 71148 B，不能作为比对样本）。

### 1.3 存储证据（与读口互相印证）

- `D:\todaycap\view-data\messages.json`：grep「我搬到上海了」全库 **0 命中**；「记住：我住在杭州」独立句 **0 命中**（仅 12-03/12-04 他轮同题文本，属不同会话/账号）。买牛奶(18:34:47.253Z)/取消面试(18:35:41.134Z) 均在（L2872–2897）。
- `D:\todaycap\view-data\memory.json`（记忆侧同秒落账）：
  - `fact-d0dcffea` 「我住在杭州」createdAt=2026-12-06T18:33:35.455Z，`source="对话 · 你说的"`，certainty=stated，expiresAt=1796582050247、supersededBy=fact-04f3c437…；
  - `fact-04f3c437` 「我搬到上海了」createdAt=18:34:10.247Z，`source="对话 · 你说的"`。
  - source 字面值与前端直写参数一致；服务端聊天记忆抽取走的是「对话抽取·…」口径——同秒记忆落账、消息不落账的不对称，正是"前端直写记忆接口"的指纹。
- 浏览器侧残留机制：两轮仅存在于 localStorage `tomorrow.v1.own-29f1a908-…`（49187 B，`convs[0].html` 快照内含这两轮 HTML）——刷新后由本机状态渲染，服务端无副本；换设备/清缓存即永久消失。

### 1.4 复现事故记录（如实披露）

- 我的测试事实"…我住在测试市"含"住"触发**城市槽位对账**：save 时 supersede 了 fact-04f3c437（expiresAt=1796583844230、supersededBy→fact-a868e24d）。
- 随后 `DELETE /api/tomorrow/memory/fact-a868e24d`（mode:clear，200）后：04f3c437 留下**悬空 supersededBy 指针**，且「我住在杭州」(fact-d0dcffea) 行与其历史行被连带清除（污染前后备份核对确认）。
- 修复过程（两步）：① 曾以 API 重发"我搬到上海了"（临时体文件 ascii 编码损坏中文，落成脏事实 "??????" 后删除）；② 最终以审计前读到的原始字段**字节级还原** `memory.json`：删脏事实及其历史行、恢复 04f3c437 活动态（expiresAt=null、去 supersededBy、lastRefreshedAt=1796582050247）、重放 fact-d0dcffea 全字段（含四哈希 fd219468…/5e44aaf8…/a74b7c7d…/baf12a10… 与 supersededBy=04f3c437）、重建其 v1 create 历史行（changedAt=18:33:35.455Z）。
- 复验（修复后）：`GET memory` ok=true items=20、fact-04f3c437 活动且 source/certainty 与原始一致、无 "?????" 垃圾、杭州正确被排除；`GET messages` highWatermark=95 不变。污染前备份存 `%TEMP%\memory.json.xv-polluted-backup`（可查证）。

### 1.5 问题清单（只列证据，不给建议）

| # | 问题 | 证据 |
| --- | --- | --- |
| P-1 | **写口旁路（真问题）**："记住：/记一下/记一件事/帮我记/记录一下"句式的对话轮次永不进消息库——前端直接 POST /api/tomorrow/memory，/api/chat → messageStore 未被执行；同分钟"提醒我明天买牛奶"(18:34:47)/"取消明天的面试"(18:35:41) 落盘对照确证 | tomorrow.html L11462-11492/L11607-11615；浏览器网络日志（仅 POST memory，无 POST chat）；messages.json L2872-2897 vs 18:33/18:34 缺失；messages API highWatermark=95 |
| P-2 | **服务端会话历史永久缺轮**：该两轮仅存浏览器 localStorage（`tomorrow.v1.<owner>.convs` html 快照），服务端无任何副本，换设备/清缓存即消失 | localStorage 49 KB 快照含两轮；messages.json 全库 grep 零命中 |
| P-3 | **复现该类数据操作有连带副作用**：记忆直写触发槽位对账 supersede；DELETE(mode:clear) 会连带清除被其 superseded 的旧事实行及其历史行——本次已按原始证据还原并备份，但说明"发记住+删除"不可作为无副作用复现手段 | 事故记录 1.4；`server/tomorrow/memory.js` eraseMemoryHistory(L108-123)；%TEMP% 备份 |

---

## ② 抽查 a 截图 14/16 同帧 —— 复核成立，已重截视觉证据

### 2.1 同帧确认（复现步骤）

1. `Get-FileHash` SHA256：`14-memory-after-hangzhou.png` == `16-memory-after-shanghai.png` == `18F43B9FFD5C17B8E2B6CF1EA9784A6A06D9E98C67480E97B92315C90664B5AB`，均 49672 B——**字节级同一帧**。
2. 原报告 §2.1 步骤 3/5 宣称的"新增杭州/仅剩上海"两态行级截图证据实际不存在（结论由存储证据独立支撑，不受影响）。

### 2.2 重截（2026-12-06 19:03Z，公网 beta05，375×812，同款 Playwright 浏览器）

- 记忆页 DOM/截图确认：摘要 **"事实 20 条"**；事实记忆区末条为 **"我搬到上海了 · 用户声明 · 未核实 · 来源：对话 · 你说的"**；**"我住在杭州"不在事实记忆区**（仅在候选区有一条历史抽取候选"用户住在杭州（模型 · 待确认 · 我猜的）"，属待确认候选，非已确认事实）→ **旧条消失，视觉确认**。
- 产物：`C:\todaycap\shots\p0-e2e\xv-r0-memory-recheck.png`（全页，480800 B，SHA256 B91B70A2…）+ `xv-r0-memory-tail.png`（视口，46002 B，事实区尾部+展开卡片）。

### 2.3 问题清单

| # | 问题 | 证据 |
| --- | --- | --- |
| P-4 | **原报告证据链缺陷**：14/16 同帧，宣称的两态行级截图证据缺失（原报告未自检 sha256 重复） | 两文件 SHA256 全等；重截产物补齐视觉证据 |

---

## ③ e2e flake 句"6 次历史全在禁令前" —— 核实成立（含 1 处口径小误差）

### 3.1 复现步骤与证据

1. **禁令原文**：`lib/prompts.js` L47 现含："…所以不说『记下了/到点提醒你/撤了/已取消』；…" ✓
2. **禁令落地提交**：`git show 9cea3e4` author date `2026-12-06 17:23:08 +0000` = **北京 2026-12-07 01:23:08**；diff 中 lib/prompts.js `+1` 行正是该禁令句（提交说明亦写"不说『已取消/到点提醒你/还留着』"）✓
3. **e2e 运行时间**：`D:\todaycap\e2e-3803-run.log`（UTF-16 LE）CreationTime 10:19:03 本地(UTC-8)=北京 02:19:03，LastWriteTime 10:23:42=北京 02:23:42；文件末行"合计 1 个问题 {"fake":1}" → 运行窗口 02:19–02:23，**晚于禁令 01:23** ✓（报告写"02:22–02:26"，实际文件窗口早约 3 分钟起、早约 3 分钟止——不影响先后关系）。
4. **历史 6 次"到点提醒你"时间**（messages.json 全库恰 6 处，全部 assistant 消息）：
   | 行 | ts |
   | --- | --- |
   | L3231 | 2026-12-03T12:34:25.559Z |
   | L3263 | 2026-12-03T12:34:40.219Z |
   | L3340 | 2026-12-03T12:36:31.334Z |
   | L3378 | 2026-12-03T12:36:34.535Z |
   | L3725 | 2026-12-03T13:16:57.710Z |
   | L5563 | 2026-12-05T08:40:19.541Z |
   全部早于禁令（01:23 12-07）✓；禁令后全库无新增该短语 ✓。
5. **"到点提醒你动一动"**：全库 grep「动一动」0 命中 → 失败句为单次采样独特变体 ✓。
6. **判定词正则**：`scripts/everyday-e2e.cjs` L23 FAKE 正则含「到点提醒你」（L48 用 last.match 判定）✓ —— 判定由脚本正则做，服务端无该短语注入规则。

### 3.2 问题清单

| # | 问题 | 证据 |
| --- | --- | --- |
| P-5 | **口径小误差（非实质）**：报告称"e2e 运行（02:22–02:26）"，日志文件实际窗口 02:19:03–02:23:42 北京（创建时间更早） | e2e-3803-run.log 文件时间戳；末行 fake:1 原文 |
| P-6 | **风险口径**：禁令为提示词级约束，历史 6 次先例 + 本次 1 次违约说明模型可能复发（复核原文已定性 flake；本轮无新证据改变定性） | 6 次历史时间线 + 02:22 失败句 |

---

## 本轮未覆盖（明确写出）

- 语音线 5 项见 `audit-find-语音线.md`；未重跑 20 句 e2e（沿用日志证据）；未 OCR 原始截图 12/13/15/17-20（沿用 xv-round-p034 已验结论）；beta05 记忆页"偏好/禁忌"区未逐条核对；localStorage 中 p0-e2e 浏览器上下文的复现残留轮次（客户端态）未清除（不影响服务端与截图产物）。
