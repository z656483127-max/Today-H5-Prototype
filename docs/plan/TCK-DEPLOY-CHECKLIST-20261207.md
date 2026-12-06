# TCK 部署检查单（⑪）—— 同步 / 开开关顺序 / 验证 / 回滚（2026-12-07）

> 用途：**cc 生成主流程合并 master 后**，按本单把 TCK 灰度到 demo 内测环境（`D:\chatgpt today验证路径\demo-acceptance`，端口 3803）。
> 基线：master `90619a7`（本单编写时 HEAD；提交时 master 已被并行任务推进至 `4f9746c`，与本单两个文件无交集）。执行人：DSH（推进会话）。
> 只读依据：`docs/deployment-flags.md`、`docs/plan/DSH-TASK-CARD-TCK-20261207.md` 第五节（cc 用法交付）、`docs/env-registry.json`、代码（`server/tck/**`、`app/api/tomorrow/tck/**`、`server/tomorrow/askStore.js` 等，本单编写时逐文件核对）。
> 纪律：开关默认关；只改 demo 的 `.env.local` 与重启，不手改 demo 数据；每步独立可回滚。

---

## 0. 前置条件（部署前必须逐项打勾）

- [ ] **cc 生成主流程已合并 master**：`git log --oneline -3` 最新提交在 `90619a7` 之上，包含生成主流程（选题 prompt / 写卡 prompt / 事实核对 / 重试 1 次退旧卡）与预生成。若未合并，本单不执行。
- [ ] **`TCK_PREGEN` 已登记 env-registry**：`docs/env-registry.json` 有 `TCK_PREGEN` 条目且 `default` 写明（`server/tomorrow/env-registry.test.mjs` 强制：源码新增 `process.env.X` 必须登记）。（2026-12-06 核对：已登记，默认 "0"。）
- [ ] **本地门禁全绿**（主仓，部署前跑）：
  - `node scripts/run-p5.cjs`（本单编写时 manifest 为 **2937 例**，以 `scripts/p5-manifest.json` 数字为准；cc 合并后会变，不以此数字卡死）；
  - `node --test server/tomorrow/archtest/fiveLayers.test.mjs`（五层门禁）；
  - `node --test server/tomorrow/archtest/layerReview.test.mjs`。
- [ ] **宿主产物一致**：`node scripts/build-tck-host.mjs` 重跑后 `git status` 对 `public/tck/` 无 diff（任务卡第七节第 4 条：`public/tck/host.mjs` 是构建产物，改了 `server/tck/host/host.mjs` 必须重建再提交；本单编写时 master 已一致）。
- [ ] **demo 服务健康**：`curl.exe -s http://127.0.0.1:3803/api/health` = 200。
- [ ] **demo 开关全关基线**：demo 的 `.env.local` 无任何 `TCK_*` / `QA_CARD_V2` 条目（本单编写时已核实：无 → 全默认关）。
- [ ] **记录部署前 HEAD**：`git log --oneline -1`，填入下方记录行。
- [ ] **记录 demo 关键环境**（本单编写时已核实，部署前复看）：`REAL_MODEL_ENABLED=1`、`DEEPSEEK_API_KEY` 已配（键名在、值不落文档）、`TOMORROW_DEMO_SESSION=1`、`P5_SESSION_SECRET` 已配 → 真模型生成与演示会话可用。

> 部署记录行：部署前 HEAD = ______ ｜ 执行人 = ______ ｜ 时间 = ______

---

## ① TCK 代码同步 demo（哪些文件）

### 1.1 同步方式

`.\scripts\ops\sync-demo.ps1 -Full`（主仓 `C:\Users\Administrator\Desktop\Today-H5-Prototype` → demo）。

- 已覆盖目录：`public/`、`server/`、`app/`、`lib/`、`scripts/`（跳过 `node_modules` / `.next` / `data` / `backups`）。
- 根文件：`middleware.js`、`instrumentation.js`、`package.json`、`server-3803.js` —— **本次脚本增强后新增 `next.config.mjs`、`package-lock.json`**（见附 B）。
- **`-Full` 现在会在 build 前自动 `npm install` 并校验 esbuild / @tailwindcss/node 可加载**（新增依赖是**运行时**依赖：`POST /generate` 时 bundler 从 `node_modules` 现场 require，不是构建期）；不想装依赖用 `-SkipInstall`。
- `.env.local` 永不覆盖（demo 的配置是唯一配置源）。

### 1.2 TCK 相关文件清单（同步后逐项核对 demo 侧存在且一致）

| 路径（主仓） | 作用 | 同步后核对 |
|---|---|---|
| `public/tck/host.mjs` | TCK 宿主（esbuild 构建产物，含 React 单例） | 与主仓一致（`fc /b` 或哈希） |
| `public/tck/shim/react.mjs` `shim/react-jsx-runtime.mjs` `shim/tck.mjs` | import map 3 个映射的落点 | 存在 |
| `public/tck/today-tck.js` | 今天页 TCK 区：取数/渲染/按钮动作转发（纯逻辑可测） | 存在 |
| `public/tck/tck.css` | TCK 卡片区样式 | 存在 |
| `public/qa/qa-card.js` | QA 卡 v2 前端组件（QA_CARD_V2 开才被对话触发） | 存在 |
| `public/tomorrow.html` | 3 处钩子：import map（L55）/ `#tckToday` 容器（L2320）/ 模块脚本；`window.__tmCardAction` 动作桥（L6654）；`/qa/qa-card.js` script 标签（L13425） | 行数 ≤13437（行数门测试口径） |
| `app/api/tomorrow/tck/today/route.js` `generate/route.js` `bundle/[hash]/route.js` `feedback/route.js` `seen/route.js` | TCK 五接口（today/generate/bundle + 反馈 feedback + 曝光 seen；TCK_CARD 关 = 404 零读） | 存在 |
| `app/api/tomorrow/asks/route.js` `asks/[askId]/answer/route.js` | QA v2 两接口（QA_CARD_V2 关 = 404 零读） | 存在 |
| `server/tck/**`（feature / store / sources / generate / bundler / gate / zip / runtime / host） | TCK 服务端全套 | 存在 |
| `server/tomorrow/askStore.js` `application/asks.js` `contracts/askCardV2.js` `application/askUser.js` `application/chat.js` `chat/reply.js` `lib/tools.js` | QA v2 服务端接线 | 存在 |
| `next.config.mjs` | `serverExternalPackages: ['esbuild','@tailwindcss/node','lightningcss']`（**旧脚本不复制它，会漏**） | demo 侧含这三行 |
| `package.json` + `package-lock.json` | 5 个新依赖（esbuild/acorn/tailwindcss/@tailwindcss/node/lucide-react） | `-Full` 已 `npm install` |
| `docs/env-registry.json` | 开关登记（TCK_CARD/TCK_DAILY_LIMIT/QA_CARD_V2/TCK_NODE_PATH/TCK_PREGEN 均已在） | 前置 0 已查 |

### 1.3 同步后必查三件（部署成败关键，漏一个都是静默坑）

1. **demo `next.config.mjs` 含 `serverExternalPackages` 三行** —— 本单编写时实测 demo 侧还是旧版（无这三行），且旧版 sync-demo.ps1 不复制该文件。不补：TCK 路由运行期 require esbuild 报错。
2. **demo `node_modules\esbuild` 与 `node_modules\@tailwindcss\node` 存在** —— 本单编写时实测 demo 均缺（旧脚本从不装依赖）。不补：`POST /generate` 必然 502（bundler 运行时缺依赖），而 build 会成功（静默）。
3. **demo `public\tck\host.mjs` 与主仓一致**。

---

## ② 开开关顺序：TCK_CARD → TCK_PREGEN → QA_CARD_V2

原则：**每步只开一个开关、观察一个本地日再开下一个；改动只有 demo `.env.local` 一行 + 重启 3803；每步独立回滚（关掉即回）。**

| 步 | 开关 | 前提 | 一句话 |
|---|---|---|---|
| 0 | 全关 | 部署完成 | 跑通"关态基线探针"（4.2），作为所有回滚的验收对照 |
| 1 | `TCK_CARD=1` | 第 0 步通过 | 只影响 TCK 三接口 + 今天页 TCK 区（页面有卡才显示；无卡 hidden） |
| 2 | `TCK_PREGEN=1` | 第 1 步观察通过；cc 主流程已合 | 预生成/异步生成（语义以 cc 落地代码为准，见 2.2） |
| 3 | `QA_CARD_V2=1` | 第 1、2 步通过 | 影响面最大：对话 schema/工具路径 + 新接口 + 新前端卡 |

开关生效方式（每步相同）：编辑 demo `.env.local` → 加一行 `TCK_CARD=1`（或把该行改 `0` 回滚）→ 重启 3803（`.\scripts\ops\sync-demo.ps1 -Full -SkipInstall` 或 `start-all.ps1`）→ 跑探针。

### 2.0 全关基线（必做，回滚的验收标准）

- 三开关全关（不设或 =0）→ 重启 → 跑 4.2 关态探针：**H1–H3 404（`tck.disabled`）+ H4 404（`qa.disabled`）**；手机今天页无 TCK 区、旧 JSON 卡照常。
- 把探针输出存档（截图 + 文本），作为"回滚成功 = 回到该基线"的机械化判据。

### 2.1 第 1 步：TCK_CARD=1

**观察指标（全部通过才进第 2 步）**：

| # | 指标 | 方法 | 通过标准 |
|---|---|---|---|
| 1 | 空清单也 200 | `GET /api/tomorrow/tck/today`（带 token，见 4.3） | 200，`{"object":"tckCards","dayKey":"…","items":[]}` |
| 2 | 无卡时页面无变化 | 手机打开今天页 | `#tckToday` 保持 hidden；旧 JSON 卡流程照旧 |
| 3 | 手动生成可用 | 先聊 1–2 句，再 `POST /generate` | 200 `{"object":"tckCards","items":[{"hash":64位,…}],"quota":{"used":N}}`（一批 1–3 张）；无素材 → 422 `tck.no_facts`（不算错） |
| 4 | 落盘 | 看 `data/tck/`（口径：`STORE_DATA_DIR` 或 cwd/data） | `bundles/<hash>.tckb` + `index.json` 生成，`quota.used+1` |
| 5 | 卡片渲染+动作 | 手机今天页 | 出现 TCK 卡；点卡内按钮 → 输入框被填入（`chat.composer.fill`） |
| 6 | 每日上限 | 连续生成超过 `TCK_DAILY_LIMIT` | 429 `tck.daily_limit`；同 hash 重复生成去重不计次 |
| 7 | 无副作用 | `GET /api/health`、聊天/明天页 | 200；行为与关态一致（零读口径之外无变化） |

**回滚**：`.env.local` 改 `TCK_CARD=0`（或删行）→ 重启 → H1–H3 回到 404、页面无 TCK 区。`data/tck/` 数据保留无害（接口关态不读它）。

### 2.2 第 2 步：TCK_PREGEN=1（cc 主流程落地后）

**语义以代码为准**：本单编写时 master 无此开关（`docs/env-registry.json` 与代码均无）。预期语义：**今日卡预生成**——打开今天页/到点自动触发（异步后台任务，页面显示"正在整理今天的事"），不再只靠手动 `POST /generate`（对应任务卡第六节"接口请做成异步"）。**部署时先读 cc 落地代码与环境登记，与本单预期逐条核对；不一致以代码为准并在本单空白处标注差异。**

> **cc 2026-12-06 落地差异标注（以代码为准）**：
> - 已登记：`TCK_PREGEN`（默认 0）、`TCK_PREGEN_MORNING_HOUR`（默认 7）、`TCK_PREGEN_EVENING_HOUR`（默认 17，须 ≥17）。
> - **只有一套实现**：`server/tomorrow/application/tckPregen.js`。两个触发点都落到它：部署入口 `server.js` / `server-3803.js` 的 60s 轮询（`TCK_CARD=1 && TCK_PREGEN=1` 即起，不依赖 `ROUTINES_TICK`）；例程 tick 附跑 `server/tck/pregenerate.mjs`（生产路径委托同一实现）。两路同开不会重复：按 owner + 业务日 + 批次（早/晚）幂等，同进程有占位集合，同人有生成互斥。
> - 窗口：业务时区早 7 点、晚 17 点整点小时内（不是 07:30 单次）；对象：近 3 天真打开过今天页 / 手动触发过生成的 owner（不是全体账号），单 tick 最多 5 人。
> - 走完整主流程：禁忌（含同义词）、反馈/疲劳、置顶、早晚批次、`TCK_DAILY_LIMIT`（429）、简报暂停（423）全部生效；预生成卡 meta `trigger:'pregen'`。
> - 指标 1 的"打开页面自动出卡"由前端 `{auto:true}` 生成负责（任务卡第十三节），预生成只负责"到点提前备好"。
> - 指标 5 计费：仍是 `chat_runs` 维度，预生成会占用户聊天额度（若计费开启）——待产品拍板。

**观察指标**：

| # | 指标 | 通过标准 |
|---|---|---|
| 1 | 自动出卡 | 打开今天页 → 无手动操作出现卡片（或"正在整理"占位后出卡） |
| 2 | 异步行为 | `POST /generate` 响应/轮询符合 cc 契约；`sourceRuns` 显示各源计数（conversation/memory/task[+ask]） |
| 3 | 真模型链路 | demo 已 `REAL_MODEL_ENABLED=1` + DEEPSEEK 密钥已配 → 生成走真模型（单卡约 20–60s）；失败重试 1 次后**自动退旧 JSON 卡**（不白屏） |
| 4 | 上限仍生效 | 预生成同样受 `TCK_DAILY_LIMIT` 约束（429） |
| 5 | 计费 | 暂用 `chat_runs` 维度（任务卡第六节）；账本无异常增长 |
| 6 | 页面不卡 | 预生成期间聊天/明天页交互正常 |

**回滚**：`TCK_PREGEN=0` → 重启 → 回到手动触发生成行为；已生成的卡仍在（可留可清，见 ⑤）。

### 2.3 第 3 步：QA_CARD_V2=1

**生效面（比前两步大，涉及对话主链路）**：
- askUser 工具 schema 扩展：`time` 题型 / options 放宽到 10 / `title` 必填 / `skipLabel` / `collects`；
- 对话里带 askId 的 v2 结构走新组件 `public/qa/qa-card.js`（分页/多选/填"其他"≤500 字/跳过）；
- 提问-答复记录落 `asks.json`（pending/answered/skipped；7 天过期只读计算；每人 200 条上限；askId 服务端生成）；
- 新增 2 接口：`GET /api/tomorrow/asks?conversationId=…`、`POST /api/tomorrow/asks/[askId]/answer`；
- TCK 采集追加第 4 源 `ask`（`sourceRuns` 出现 ask 行）；
- 上下文注入：answered/skipped 提示文案进入发给模型的 messages。

**观察指标（全部通过才算灰度成功）**：

| # | 指标 | 方法 | 通过标准 |
|---|---|---|---|
| 1 | 新问答卡渲染 | 对话触发 ask_user | 手机出现 qa-card.js 新卡；多选/填"其他"/跳过可用 |
| 2 | 提问记录 | `GET /api/tomorrow/asks?conversationId=…` | 200，items 含该 askId（pending） |
| 3 | 答案回传 | `POST …/answer` `{"answers":[{"qid":"…","optionIds":[…]}]}` | 200；不同内容重复提交 409；同内容幂等 200；`{"skipped":true}` → 200 |
| 4 | 状态恢复 | 刷新对话页 | 已答显示"已回答"，pending 仍可答 |
| 5 | TCK 源联动 | 再生成一次卡 | `sourceRuns` 出现 `ask` 源；`asks.json` 落盘 |
| 6 | 旧口径冻结 | 关态复测 | `QA_CARD_V2=0` 时 schema 逐字回旧（qa-card.test 冻结口径）+ 2 接口 404 |

**回滚**：`QA_CARD_V2=0` → 重启 → 2 接口 404、对话回旧 ask 卡、schema 回旧口径；`asks.json` 数据保留（接口关态不读）。

---

## ③ env 清单（默认值 + 含义）

> 全量清单以 `docs/env-registry.json` 为准；下表为本单涉及 4 项 + 1 项相关。demo `.env.local` 当前不含任何 TCK/QA 条目 = 全部默认关。

| 变量 | 类别 | 默认 | 含义（代码口径） | 消费点（单一真相） |
|---|---|---|---|---|
| `TCK_CARD` | feature-flag | `"0"` | **TCK 内测卡总开关**。关 = 三接口（today/generate/bundle）一律 404 零读（不碰会话/认证/存储）、页面 `#tckToday` 保持 hidden、旧 JSON 卡流程完全不变；开 = 三接口可用 | `server/tck/feature.mjs` `tckEnabled` → `app/api/tomorrow/tck/*` |
| `TCK_DAILY_LIMIT` | tuning | `"12"` | **每账号每本地日卡片生成次数上限**。未设/非法回落 12；当日新生成数达上限 → 429 `tck.daily_limit`；同 owner 同 hash 重复保存 = 去重命中，不重复计次 | `feature.mjs` `dailyLimitOf` → `server/tck/store/index.mjs` |
| `TCK_PREGEN` | feature-flag | `"0"` | **今日卡预生成开关**。开 = 早/晚窗口为近 3 天活跃者自动预生成（软删除账号不再预生成）；关 = 打开今天页时现生成。见 2.2 | `server/tomorrow/application/tckPregen.js`（已登记） |
| `QA_CARD_V2` | feature-flag | `"0"` | **QA 卡 v2 总开关**。关 = 旧行为逐字不变、2 接口（asks/answer）404 零读；开 = askUser schema 扩展（time/options≤10/title 必填/skipLabel/collects）+ 提问记录 asks.json + 答案接口 + `public/qa/qa-card.js` 新问答卡 + TCK 第 4 源 ask + 上下文注入 | `server/tomorrow/askStore.js` `qaCardV2Enabled`（路由/聊天接线/上下文注入共用；TCK 采集源 `server/tck/sources/ask.mjs` 直接读 `env.QA_CARD_V2`，口径相同） |
| （相关）`TCK_NODE_PATH` | storage-path | `null` | TCK 打包依赖目录（esbuild/tailwindcss 等）；缺省用 `cwd/node_modules`（demo 即 demo 目录的 node_modules） | `server/tck/bundler.mjs` `defaultNodePaths` |

**改法**：demo `.env.local` 加/改一行（如 `TCK_CARD=1`）→ 重启 3803 生效。`.env.local` 是唯一配置源，不在主仓改。

---

## ④ 部署后验证清单（curl / 开关开合 / 真机截图）

### 4.1 会话与通用探针

```powershell
# 健康
curl.exe -s http://127.0.0.1:3803/api/health
# 期望 200，status=ok|initializing

# 启动日志里的发布行（demo view-out.log）：[tomorrow-release] {...}
# 期望 version = 主仓 HEAD 前 7 位。
# 注意：release.cjs 的 flags 列表不含 TCK_CARD/QA_CARD_V2（既有事实，本单不改 release.cjs——
# 属主仓 app/ 目录，超出本单写域）；TCK 开关状态一律以 4.2/4.3 探针为准。

# 演示会话（TOMORROW_DEMO_SESSION=1 才签发；把 token 填入下方所有探针的 <token>）
curl.exe -s -X POST http://127.0.0.1:3803/api/tomorrow/session
# 期望 {"object":"demo_session","actor":"…","token":"…"}
```

### 4.2 关态基线探针（全关时，期望 H1–H3 404 + `tck.disabled`，H4 404 + `qa.disabled`）

```powershell
curl.exe -s -i http://127.0.0.1:3803/api/tomorrow/tck/today            # H1 → 404 {"code":"tck.disabled"}
curl.exe -s -i -X POST http://127.0.0.1:3803/api/tomorrow/tck/generate # H2 → 404 {"code":"tck.disabled"}
curl.exe -s -i http://127.0.0.1:3803/api/tomorrow/tck/bundle/abc       # H3 → 404 {"code":"tck.disabled"}
curl.exe -s -i "http://127.0.0.1:3803/api/tomorrow/asks?conversationId=x" # H4 → 404 {"code":"qa.disabled"}
```

### 4.3 开态探针（TCK_CARD=1 后；带 4.1 的头部）

```powershell
# 今天清单（无卡也 200）
curl.exe -s -H 'X-Requested-With: fetch' -H 'x-p5-session: <token>' http://127.0.0.1:3803/api/tomorrow/tck/today
# 期望 200 {"object":"tckCards","dayKey":"…","items":[...]}

# 生成（先聊 1–2 句再跑；无素材 422 不算失败）
curl.exe -s -X POST -H 'X-Requested-With: fetch' -H 'x-p5-session: <token>' http://127.0.0.1:3803/api/tomorrow/tck/generate
# 期望 200 {"object":"tckCards","dayKey":"…","slot":"morning|evening","items":[{"hash":"<64位>",…}],"quota":{"used":N,"limit":12}}
#     或 422 {"code":"tck.no_facts"} / 429 {"code":"tck.daily_limit"}（达到上限）

# 取包：本人 200 zip；不存在 404；他人 403（用两个不同 actor 会话验证越权 403）
curl.exe -s -i -H 'X-Requested-With: fetch' -H 'x-p5-session: <token>' http://127.0.0.1:3803/api/tomorrow/tck/bundle/<hash>

# QA 开关探针（第 3 步开 QA_CARD_V2 后）
curl.exe -s -H 'X-Requested-With: fetch' -H 'x-p5-session: <token>' "http://127.0.0.1:3803/api/tomorrow/asks?conversationId=<convId>"
curl.exe -s -X POST -H 'X-Requested-With: fetch' -H 'x-p5-session: <token>' -H 'Content-Type: application/json' -d '{"answers":[{"qid":"<qid>","optionIds":["<optionId>"]}]}' http://127.0.0.1:3803/api/tomorrow/asks/<askId>/answer
# 期望 200 / 400 ask.invalid_answer / 404 / 409 ask.already_answered（不同内容重复）
```

### 4.4 开关开合演练（每一步都必须做）

开 → 探针按 4.3 变化 → **关 → 探针逐字回到 4.2 基线**。关即回滚的机械化验证，缺一步不算通过。

### 4.5 真机截图（存 `C:\todaycap\shots\tc\`，命名 `tc-<日期>-<编号>.png`）

- 手机（或 375×812 移动仿真）访问 LAN `https://192.168.18.4:8443` 或公网 cpolar（以 dashboard 当前地址为准；历史样例 `https://31529052.r3.cpolar.cn`）。
- 截图清单（每张都要）：
  - S1 全关基线：今天页无 TCK 区（旧 JSON 卡照常）；
  - S2 `TCK_CARD=1`：今天页 TCK 卡渲染（亮/暗主题各一）；
  - S3 按钮动作：点卡内按钮 → 输入框被填入；
  - S4 上限：429 后的页面提示；
  - S5 `QA_CARD_V2=1`：对话里 QA 卡（多选/填"其他"/跳过）→ 提交答案 → 刷新状态恢复；
  - S6 回滚后：同 S1。

---

## ⑤ 回滚方案（关开关即回旧 JSON 卡）

**总原则**：三个开关默认关时，页面/接口/数据与旧版逐字一致（冻结测试口径）；**关掉开关 = 回旧 JSON 卡，不需要回滚代码**。

| 级别 | 动作 | 结果 |
|---|---|---|
| 回滚 3 | `QA_CARD_V2=0` → 重启 | asks/answer 接口 404；对话回旧 ask 卡；schema 回旧口径（旧行为逐字不变） |
| 回滚 2 | `TCK_PREGEN=0` → 重启 | 回到手动 `POST /generate` 触发生成 |
| 回滚 1 | `TCK_CARD=0` → 重启 | 三接口 404 零读；`#tckToday` 隐藏；今天页完全走旧 JSON 卡流程（该流程从未被替换，只是并列新增） |

**数据处置**：
- `data/tck/`（卡片包 + index.json）与 `data/asks.json` **保留即可**——接口关态不读它们，不影响其他域；
- 如需彻底清理：先备份再删（数据目录口径 = `STORE_DATA_DIR` 或 cwd/data），**只删 tck 与 asks，不碰其他域文件**。

**代码回滚（仅开关回滚不足以解决时）**：主仓 git 回滚到上一版 → `sync-demo.ps1 -Full` 重新同步。本单默认不走到这步。

**回滚验收**：任何一步回滚后，探针必须逐字回到第 2.0 步存档的"全关基线"。

---

## 附 A：执行顺序总表（照着做）

1. 第 0 节前置逐项打勾（含 cc 已合并、TCK_PREGEN 已登记、门禁全绿）→
2. 同步：`.\scripts\ops\sync-demo.ps1 -Full`（含 npm install）→ 1.3 三件必查 →
3. 第 2.0 全关基线探针存档 →
4. `TCK_CARD=1` → 2.1 七项指标 + S2–S4 截图 → 通过后保持 →
5. `TCK_PREGEN=1` → 2.2 六项指标（语义先核对代码）→ 通过后保持 →
6. `QA_CARD_V2=1` → 2.3 六项指标 + S5 截图 →
7. 回滚演练一次（三开关全关 → 基线复现）→ S6 →
8. 归档：截图 + 探针文本 + 开关矩阵，更新本单部署记录行。

## 附 B：本次脚本增强（sync-demo.ps1，随本单提交）

| 改动 | 原因（实测） |
|---|---|
| 根文件列表新增 `next.config.mjs`、`package-lock.json` | demo 侧 `next.config.mjs` 还是旧版（无 `serverExternalPackages`），且旧脚本不复制它 → TCK 路由运行期必炸 |
| `-Full` 默认执行 `npm install --no-audit --no-fund` + 校验 esbuild / @tailwindcss/node 可加载（`-SkipInstall` 跳过） | demo `node_modules` 无 esbuild / @tailwindcss/node（旧脚本从不装依赖），build 会成功但 `POST /generate` 必 502（静默坑） |

增强后用法不变：`-Full`（同步+build+重启+回归，含装依赖）、`-Full -SkipInstall`（确信依赖已齐时省时间）、无参（只同步）。
