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
- **docs/evals（2026-12-07 修复）**：`docs/`、`evals/` 按 git tracked 清单同步（`scripts/ops/demo-sync.cjs`，
  `git -c core.quotepath=false ls-files -z`）——此前手工部署用默认 `git ls-files`，非 ASCII 路径被转义成
  `\345\...` 串，52 个中文/带圈号文件名的 docs/evals 从不进 demo。同步后日志 `[docs/evals] ... nonAscii=52 verified=284`，
  失败 `exit 1`。
- 根文件：`middleware.js`、`instrumentation.js`、`package.json`、`server-3803.js` —— **本次脚本增强后新增 `next.config.mjs`、`package-lock.json`**（见附 B）。
- **发布留痕（2026-12-07）**：`-Full` 会用 `git rev-parse --short HEAD` 解析主仓 commit（解析失败 `exit 1`），
  写入 demo `.env.local` 的 `TOMORROW_BUILD_SHA` + 重启进程 env；重启后校验 `[tomorrow-release]` banner
  `version == 本次 SHA`（不匹配 `exit 1`），并写 `C:\todaycap\logs\deploy-manifest.json`（历史 `deploy-manifests.jsonl`）。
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

**改法（D-P0 开关固化后，见 ⑥）**：demo `.env.local` 加/改一行（如 `TCK_CARD=1`）→ 用 `sync-demo.ps1 -Full` 或 `start-all.ps1` 重启 3803（这两个入口已自动把 43 键固化清单注入并通过子进程 env 继承）→ 跑 `scripts/ops/runtime-switches.ps1 -Check` 复核。`.env.local` 仍是部署侧配置源；没写进 `.env.local` 的键由 ⑥ 清单默认值兜底，不再依赖父 shell env。

> **内测期各开关的"应该是什么值"**（含 MANAGE_BYPASS/ROUTINES_TICK/TASK_REAPER_TICK/LABEL_PRODUCER_ENABLED/TOMORROW_EXTRACT_MODEL 五个本表外开关）见 **附 C「内测开关表」**（2026-12-07 P1-7 追加），含逐开关回滚与"env 关、运行时开"不一致的核对方法。

---

## ④ 部署后验证清单（curl / 开关开合 / 真机截图）

### 4.1 会话与通用探针

```powershell
# 健康
curl.exe -s http://127.0.0.1:3803/api/health
# 期望 200，status=ok|initializing

# 启动日志里的发布行（demo view-out.log）：[tomorrow-release] {...}
# 期望 version = 主仓 HEAD 前 7 位。
# 2026-12-07 起 sync-demo.ps1 -Full 已自动：解析 SHA → 写 demo .env.local/进程 env → 重启后校验
# banner version == 本次 SHA（不匹配 exit 1）；部署清单 C:\todaycap\logs\deploy-manifest.json。
# 修复前 demo 非 git 仓且无 TOMORROW_BUILD_SHA → banner 恒 version:"unknown"（已修）。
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

## ⑥ 运行态开关固化（D-P0，2026-12-07 追加；键数演进 8→9（`TOMORROW_AGENT_TASKS`）→11（影子/检查员）→15（INF-03 三源+INF-06 观察期）→16（KG-01 `TOMORROW_RELATION_EXTRACT`）→25（batch-1：`LABEL_PRODUCER_ENABLED` + 8 个 feature-flag）→28（批次2：三源开 1 + `TASK_RETRY_BACKOFF`/`TOMORROW_PROMPT_PREFIX_CACHE`/`REAL_OBSERVATION_ENABLED`）→29（`TOMORROW_MEMORY_AUTO_COMMIT`）→30（`TCK_SOURCE_SEASON`）→**34 键**（2026-12-10 全家桶 +3：`TOMORROW_DS_FILES`/`TOMORROW_OCR_ENABLED`/`TOMORROW_SUITE_WEB_TOOLS`；ASR/TTS 已在 batch-1 的 8 键内）→**43 键**（2026-12-10 A1 底座统一入口 +1：`TOMORROW_RUNTIME_V1`，内测 1 / 生产先关 0））

> **问题（full-audit C-01 / D-P0）**：8 个运行态开关过去只存在于"人工启动 3803 的那个父 shell"的 env 里，
> repo 部署脚本与 watchdog 都不注入 → 重启 / 换环境即回退：TCK 三接口回 404、预生成停摆、QA v2 消失、
> 管控轮询状态漂移。修复前实测（2026-12-07）：运行中 3803 进程 env = `MANAGE_BYPASS=1 / ROUTINES_TICK=1 /
> TASK_REAPER_TICK=1 / TCK_DAILY_LIMIT=20`，而 `.env.local` 写的是 `0/0/0/12` —— 重启一次就"变天"。
>
> **修法**：唯一清单 `scripts/ops/runtime-switches.json` + 唯一实现 `scripts/ops/runtime-switches.ps1`；
> 三条重启路径（start-all / sync-demo / watchdog）统一 dot-source 注入，启动后自动校验（进程 env + 启动日志 + 接口）。

### 6.1 固化清单（唯一源：`scripts/ops/runtime-switches.json`）

| # | 开关 | 固化值 | 运行时含义（核准点） |
|---|---|---|---|
| 1 | `TCK_CARD` | `1` | TCK 内测卡总开关；关 = today/generate/bundle 三接口 404 零读（`server/tck/feature.mjs`） |
| 2 | `TCK_PREGEN` | `1` | 今日卡定时预生成；需 `TCK_CARD=1` 双门控；早/晚窗口（`server-3803.js` TCK 轮询块） |
| 3 | `QA_CARD_V2` | `1` | QA 卡 v2 总开关；关 = asks/answer 404、askUser schema 回旧口径（`server/tomorrow/askStore.js`） |
| 4 | `MANAGE_BYPASS` | `0` | 管理 CAS / 队列恢复轮询；=1 会打开管理面并隐式拉起例程/租约/简报三块轮询（附 C.1）。**审核②（2026-12-07）：内测保持 0——内部端点不暴露** |
| 5 | `ROUTINES_TICK` | `1` | 例程驱动 60s tick；**审核②后由 0 改 1**（cc 2026-12-07 决定内测显式开，不依赖 `MANAGE_BYPASS` 联动） |
| 6 | `TASK_REAPER_TICK` | `1` | 任务租约回收 60s tick；**审核②后由 0 改 1**（同上，独立开关显式开） |
| 7 | `TOMORROW_EXTRACT_MODEL` | `1` | 聊天记忆抽取走真模型（内测建议开） |
| 8 | `TCK_DAILY_LIMIT` | `12` | 每账号每本地日卡片生成上限（配额非开关；改后重启生效） |
| 9 | `TOMORROW_AGENT_TASKS` | `1` | **2026-12-08 追加（DSH #14）**：后台任务（任务执行者）功能开关；代码默认 `0`，部署清单显式开；`0` = 主控看不到派活工具、应用层拒绝新建（详见 `docs/plan/内测开关值-20261207.md` §9） |
| 10 | `TOMORROW_PROACTIVE_SHADOW` | `1` | **2026-12-08 cc 复核⑧**：A2 主动开口影子——只写 `proactive-shadow.json` 不发送；代码默认 `0`，内测显式开 |
| 11 | `TOMORROW_VERIFIER` | `1` | **2026-12-08 cc 复核⑧**：A4 检查员——只追加 `verifier-log.json`；代码默认 `0`，内测显式开 |
| 12 | `TOMORROW_RELATION_EXTRACT` | `1` | **2026-12-09 追加（KG-01）**：B3 图谱自动生长「写」闸——记忆维护同一次调用顺带抽「名字+关系叫法」写关系图；代码默认 `0`，此前靠父 shell 继承（重启回退），现由清单显式注入；回滚改 `0` + 重启（已有边不删；规则版写边不受此键控制，见 §12） |
| 13 | `TCK_SOURCE_CALENDAR` | `1` | **2026-12-09 批次2（三源开 1）**：今天卡片补信息源——日历条目只读投影；代码默认 `0`（0 = 与既有 3 源逐字一致），回滚改 `0` + 重启（§13） |
| 14 | `TCK_SOURCE_RELATIONS` | `1` | **2026-12-09 批次2**：人物关系只读投影（含关系叫法 label）；代码默认 `0`，回滚改 `0`（§13） |
| 15 | `TCK_SOURCE_VOICENOTES` | `1` | **2026-12-09 批次2**：语音速记只读投影（`voice-notes.json`；缺文件按空存储）；代码默认 `0`，回滚改 `0`（§13） |
| 16 | `PUSH_JUDGE_DRYRUN` | `1` | **2026-12-08 INF-06**：推送接 L1 判断层观察期（只记录不投递）；**观察期结束开关 = 改 `0` + 重启**（§11） |
| 17 | `LABEL_PRODUCER_ENABLED` | `1` | **2026-12-09 批次1 新增**：TCK 素材四轴模型标签（只补规则 unknown 的轴、≤20 素材/卡、8s 截止；关 `0` = 零模型调用、规则标签逐字回退）；部署单附 C 第 4 步 |
| 18 | `CARD_SCHEMA_V2` | `1` | **2026-12-09 批次1 受管**：卡片 v2 schema（渲染器需同版本）；代码默认 `0`、现网 `1`；回滚改 `0` = 回 v1 渲染口径 |
| 19 | `FEED_BATCHES` | `1` | **2026-12-09 批次1 受管**：日期批次流；代码默认 `0`、现网 `1`；回滚改 `0` = 回旧非批次流 |
| 20 | `REAL_MODEL_ENABLED` | `1` | **2026-12-09 批次1 受管**：真实模型外呼总门禁（关 `0` = 全部 mock）；代码默认 `0`、现网 `1` |
| 21 | `TOMORROW_AUTHN_ENABLED` | `1` | **2026-12-09 批次1 受管**：登录/会话/owner 隔离；代码默认 `0`、现网 `1`；关 `0` = 演示 owner 模式（公网/内测禁止） |
| 22 | `TOMORROW_AUTHN_ALLOW_HTTP_LOOPBACK` | `1` | **2026-12-09 批次1 受管（安全放宽）**：允许回环明文 HTTP 登录（仅内测 HTTP/LAN）；**生产 HTTPS 部署必须覆盖 `0`** |
| 23 | `TOMORROW_AUTHN_ALLOW_HTTP_LAN` | `1` | **2026-12-09 批次1 受管（安全放宽）**：允许私网段明文 HTTP 登录（仅内测 HTTP/LAN）；**生产 HTTPS 部署必须覆盖 `0`** |
| 24 | `TOMORROW_ASR_ENABLED` | `1` | **2026-12-09 批次1 受管**：语音转写调用开关；代码默认 `0`、现网 `1`；关 `0` = 语音入口显式不可用 |
| 25 | `TOMORROW_TTS_ENABLED` | `1` | **2026-12-09 批次1 受管**：语音合成调用开关；代码默认 `0`、现网 `1`；关 `0` = 语音入口显式不可用 |
| 26 | `TASK_RETRY_BACKOFF` | `1` | **2026-12-09 批次2 新增**：任务 safeRetry 指数退避+jitter；代码默认 `0`（0 = 立即重排逐字不变）；写类/对账类不重试语义不变；回滚改 `0`（§13） |
| 27 | `TOMORROW_PROMPT_PREFIX_CACHE` | `1` | **2026-12-09 批次2 新增**：只多发 `prompt.cache` 观察事件（不改请求/usage/记账/调用次数）；代码默认 `0`；回滚改 `0`（§13） |
| 28 | `REAL_OBSERVATION_ENABLED` | `1` | **2026-12-09 批次2 新增**：真实观察外呼门禁（天气/RSS；失败显式降级不伪造）；代码默认 `0`；回滚改 `0`（§13） |
| 29 | `TOMORROW_MEMORY_AUTO_COMMIT` | `1` | **2026-12-09 追加（KG-01）**：B3 图谱自动生长「写」闸——记忆维护同一次调用顺带抽「名字+关系叫法」写关系图；代码默认 `0`，此前靠父 shell 继承（重启回退），现由清单显式注入；回滚改 `0` + 重启（已有边不删；规则版写边不受此键控制，见 §12） |
| 30 | `TCK_SOURCE_SEASON` | `1` | 节气/固定节日上下文源（公式推算不读用户数据）；=1 才进采集，建议内测开 |
| 31 | `TOMORROW_DS_FILES` | `1` | **2026-12-10 全家桶（cc 复审 P0）**：官方 Files API 文件解析总开关；代码默认开（`≠'0'`，还需 `DEEPSEEK_API_KEY`）；关 `0` + 重启 = 全走本地 mammoth/pdfjs（§14） |
| 32 | `TOMORROW_OCR_ENABLED` | `1` | **2026-12-10 全家桶**：图片 / 扫描 PDF 官方 OCR（按页计费）；代码默认开（`≠'0'`）；关 `0` + 重启 = 图片显式不可用、扫描件不再兜底（§14） |
| 33 | `TOMORROW_SUITE_WEB_TOOLS` | `1` | **2026-12-10 全家桶**：`deepseek_web_search` / `deepseek_read_url` 服务端工具轮次总开关；代码默认开（`≠'0'`）；关 `0` + 重启 = 回旧聊天/后台派活路径（§14） |
| 34 | `TOMORROW_TASK_OFFICIAL_FETCH` | `1` | 后台任务读链接官方 Fetch（默认 1；=0 回滚自写直连） |
| 35 | `TOMORROW_RUNTIME_V1` | `1` | **2026-12-10 A1 底座统一入口**：`=1` 时聊天/后台任务工具走注册表 `invoke`（开关/参数/确认/每日上限/超时/记账/留痕统一做）；代码默认 `0`（不设/0 = 旧路径逐字不变）；**内测清单 = 1，生产先关（生产部署显式覆盖 0）**；回滚 = 改 `0` + 重启（§15） |
| 36 | `TOMORROW_PLAN_V1` | `0` | 主控拆计划（C 线，默认关） |
| 37 | `TOMORROW_QUALITY_V1` | `1` | 统一质检 + F1 质检前移（内测开；代码默认关，回滚 = 改 0 + 重启） |
| 38 | `TOMORROW_CHAT_TOOL_LOOP` | `1` | 多轮工具循环（内测开/生产先关） |
| 39 | `TOMORROW_CHAT_LOOP_MAX_MS` | `120000` | 循环时长上限（默认 120000ms） |
| 40 | `TOMORROW_INTERRUPT_BUDGET` | `1` | 统一打扰预算 |
| 41 | `TOMORROW_MEMORY_MERGE` | `1` | 记忆整理（规则+模型判同义） |
| 42 | `TOMORROW_EVAL_INBOX` | `1` | 失败样本回流 |
| 43 | `TOMORROW_CHAT_FILES` | `1` | 对话附件 |

**值来源优先级（三条重启路径共用）**：

1. 部署 `D:\chatgpt today验证路径\demo-acceptance\.env.local`（显式写的键优先 —— 回滚/临时关量走这里，不改代码）；
2. 主仓 `C:\Users\Administrator\Desktop\Today-H5-Prototype\.env.local`（当前显式写了清单内 12 键，含 2026-12-09 KG-01 的 `TOMORROW_RELATION_EXTRACT=1`；`TCK_SOURCE_*` 三键与 `PUSH_JUDGE_DRYRUN` 未写，由清单默认值兜底）；
3. `runtime-switches.json` 的 `switches` 默认值（`.env.local` 缺失/换环境时的 fail-safe，保证"换机不回退"）。

> 43 键每次重启都**显式 Set**（`0` 值也写），覆盖父 shell 残留；解析结果写非密钥文件
> `C:\todaycap\logs\runtime-switches.resolved.json`（含每键 source + fingerprint，便于对账）。

### 6.2 三条重启路径全部注入（本次改动）

| 重启路径 | 脚本（本仓 / 部署副本） | 注入与校验 |
|---|---|---|
| 冷启动（计划任务 `Tomorrow-StartAll`，登录时） | `scripts/ops/start-all.ps1` → `C:\todaycap\start-all.ps1` | 启动前 `Set-RuntimeSwitchProcessEnv`；健康检查后 `Test-RuntimeSwitchesEffective`；失败 `exit 1`。新增 `-CheckOnly`：不启动，只校验运行中实例 |
| 发布 / 重启 | `scripts/ops/sync-demo.ps1` | `-Full` 重启前注入；health 200 后校验；失败 `exit 1`（不再"重启完就当成功"） |
| 崩溃自动拉起（watchdog） | `C:\todaycap\beta-watch\watch3803.ps1`（**部署侧文件，不在本仓 git**） | `Resolve-RestartEnv` 在 lead-hardcoded overrides 之后合并清单 → env；拉起前日志 `[runtime-switches] …`；`[RECOVERY]` 后跑 `[SWITCH-VERIFY]`。审核②（2026-12-07）：`GUARDIAN_TOKEN` 不再写死 `fixture-guardian-secret`，改读主仓 `.env.local` 强随机值（见 C.4） |

**watchdog 补丁要点（部署侧，2026-12-07 已落机，备份 `watch3803.ps1.bak-dp0-<时间戳>`）**：

1. 新增参数 `-RuntimeSwitchesHelper`（默认主仓 `scripts/ops/runtime-switches.ps1`；缺失时回退 `C:\todaycap\`、demo `scripts\ops\` 副本）+ `-RuntimeSwitchesResolvedPath`；
2. 顶部 dot-source helper；`Resolve-RestartEnv` 在 `$LeadOverrides` 之后按 6.1 优先级合并清单全部键（当前 43 键；source 记 `runtime-switch:<来源>`），并把清单全部键加入拉起前必需键检查（缺键 fail-closed 拒绝拉起；2026-12-09 KG-01 起 required 列表改为 dot-source 后取最新清单，不再固定 8 键）；
3. 拉起前 `Write-RuntimeSwitchAudit`：日志 + `runtime-switches.resolved.json`；`restart-env.resolved.json` 增加 `requiredRuntimeSwitchKeys / runtimeSwitchSummary / runtimeSwitchFingerprint`；
4. 拉起恢复后 `Test-RuntimeSwitchesEffective`：PASS → `[SWITCH-VERIFY] PASS`；FAIL → ALERT + `restarts.jsonl`（服务已起，不自动回滚，人工按 6.4 处理）；
5. `-ResolveEnvOnly` 输出增加 43 键段（只读核对，不进入监控）。

### 6.3 启动后校验（三段证据，`-Check` 一键跑）

| # | 证据 | 手段 | 通过标准 |
|---|---|---|---|
| 1 | 进程真实 env | `scripts/ops/read-process-env.py`（Windows PEB 只读；只读清单内全部键、不落盘、不输出密钥） | 43 键逐键 = 清单值 |
| 2 | 启动日志 | 最近一份 3803 out 日志：`[tomorrow-release]` banner + `[guardian]` 启用行 | banner `MANAGE_BYPASS` 与清单一致；`MANAGE_BYPASS=0` → 无 `[manage] 队列恢复轮询`/"早晚简报调度"启用行；`ROUTINES_TICK=1` → 有"例程驱动已启用"；`TASK_REAPER_TICK=1` → 有"任务租约回收已启用"；`TCK_CARD=1 && TCK_PREGEN=1` → 有"TCK 今日卡预生成已启用"（审核②后的正确形态） |
| 3 | 接口探针 | `/api/tomorrow/tck/today`、`/api/tomorrow/asks?conversationId=…`（路由先判开关，再进鉴权） | 开 = 非 404（鉴权开时为 401）；关 = 必须 404 |

```powershell
# 只解析（三路径解析结果 + 每键来源）
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\ops\runtime-switches.ps1 -ResolveOnly
# 校验运行中实例（自动找 3803 pid / 最新 out log）；PASS exit 0，FAIL exit 1
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\ops\runtime-switches.ps1 -Check
# 冷启动脚本只校验不启动
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\ops\start-all.ps1 -CheckOnly
```

产物：`C:\todaycap\logs\runtime-switches.resolved.json`（解析结果，非密钥）、
`C:\todaycap\logs\runtime-switches.verify.log`（校验历史，非密钥）、watchdog `watch.log` 的
`[runtime-switches]` / `[SWITCH-VERIFY]` 行。

### 6.4 重启演练验收（kill + watchdog 拉起）

1. `git log --oneline -1` 记 HEAD；`runtime-switches.ps1 -ResolveOnly` 存解析结果；
2. 用**新版 watchdog**替换运行中的旧实例：`watch3803.ps1 -Stop`（优雅退出）→ 后台起 `watch3803.ps1`（确认 `status.json` = running）；
3. 模拟真崩溃：`Stop-Process -Id <3803 pid> -Force`；
4. 等 `watch.log` 出现 `[RESTART-BEGIN]` → `[RESTART-SPAWN]` → `[RECOVERY]` → `[SWITCH-VERIFY] PASS`（默认 30s 巡检 × 2 轮判定进程缺失，通常 ≤90s）；
5. 复核：`read-process-env.py` 43 键；banner/guardian 行；`/tck/today`、`/asks` 探针；`runtime-switches.ps1 -Check` 必须 exit 0；
6. 记录：新 pid / out 日志 / `runtime-switches.verify.log` 结果行，贴回本单部署记录。

### 6.5 回滚

- **单开关回滚**（推荐）：在 demo `.env.local` 写同名键（如 `QA_CARD_V2=0`，优先级最高）→ 按 6.2 任一重启路径重启 → `-Check`；值与来源随解析文件留痕。
- **整体回滚**：把 `scripts/ops/runtime-switches.json` 的 `switches` 改回旧值（或 demo `.env.local` 覆盖全部 43 键）→ 重启 → `-Check`；不需要回滚代码，数据不受影响。
- **watchdog 回滚**：用 `watch3803.ps1.bak-dp0-<时间戳>` 覆盖回旧版 → `-Stop` → 重启 watchdog（旧版恢复"不注入 8 键"的旧行为）。
- 关态行为见附 C.1"回滚"列（TCK 关 = 三接口 404、今天页回旧 JSON 卡等）。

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

---

## 附 C：内测开关表（2026-12-07 P1-7 追加 · 避免"env 关、运行时开"不一致）

> **2026-12-07 审核②修正（覆盖下文旧值）**：`MANAGE_BYPASS` 保持 **0**（内部端点不暴露）；`ROUTINES_TICK` / `TASK_REAPER_TICK` 由 0 改为 **1**（cc 决定内测显式开，不再用 `MANAGE_BYPASS=1` 联动）；`GUARDIAN_TOKEN` = **强随机**（不是 `fixture-guardian-secret`，见 C.4）。完整值表 / 生效步骤 / 核对与回滚：`docs/plan/内测开关值-20261207.md`。
>
> 覆盖 TCK 灰度涉及的 7 个开关（`TCK_CARD`/`TCK_PREGEN`/`QA_CARD_V2`/`TCK_DAILY_LIMIT`/`MANAGE_BYPASS`/`ROUTINES_TICK`/`TASK_REAPER_TICK`）+ `LABEL_PRODUCER_ENABLED` + `TOMORROW_EXTRACT_MODEL`，每个给「内测期值 / 含义 / 为什么 / 回滚」。
> demo `.env.local` 现况（2026-12-06 已核）：`TOMORROW_EXTRACT_MODEL=1`；其余 8 项无任何行 = 全默认关。含义/默认以 `docs/env-registry.json` 与代码（`server.js`/`server-3803.js` 轮询块、`server/tck/**`、`server/tomorrow/**`）为唯一口径。

### C.1 开关矩阵（9 开关 × 5 列）

| 开关 | 内测期值 | 含义（代码口径） | 为什么 | 回滚 |
|---|---|---|---|---|
| `TCK_CARD` | **1** | TCK 内测卡总开关：关 = today/generate/bundle 三接口 404 零读（不碰会话/认证/存储）、页面 `#tckToday` 保持 hidden | 本次灰度目标就是 TCK 卡，开是灰度起点（2.1 七项指标） | `=0` → 三接口 404、今天页回旧 JSON 卡流程（旧链从未被替换，只是并列新增）；`data/tck/` 保留不读 |
| `TCK_PREGEN` | **1** | 今日卡定时预生成：需 `TCK_CARD=1` 双门控；业务时区早 7/晚 17 整点小时内为近 3 天活跃 owner 预生成（按 owner+业务日+早/晚批次幂等，单 tick 最多 5 人，软删除账号不预生成） | 内测要验证"到点提前备好卡 + 异步生成"体验（任务卡第六节）；部署入口轮询与例程 tick 附跑共用同一实现（`application/tckPregen`），**不依赖 `ROUTINES_TICK`** | `=0` → 回到手动 `POST /generate`；已生成的卡保留 |
| `QA_CARD_V2` | **1**（第 3 步，2.1/2.2 观察通过后开） | QA 卡 v2 总开关：askUser schema 扩展（time 题型/options≤10/title 必填/skipLabel/collects）+ `asks.json` 提问记录 + asks/answer 2 接口 + `public/qa/qa-card.js` 新问答卡 + TCK 第 4 源 ask + 上下文注入 | 内测验证对话问答卡全链路（2.3 六项指标）；影响面最大故放最后开 | `=0` → 2 接口 404、schema 逐字回旧口径、对话回旧 ask 卡；`asks.json` 保留不读 |
| `TCK_DAILY_LIMIT` | **12**（默认；不设或显式 12） | 每账号每本地日卡片生成次数上限；手动生成与预生成同口径计次，超限 429 `tck.daily_limit`；同 owner 同 hash 重复保存去重不计次 | 内测账号少，12 次/人/天足够验证生成/去重/429 口径，又不无限烧模型计费（预生成也占 `chat_runs` 维度，计费口径待产品拍板） | 删行即回默认 12；需收紧时改小（如 3）——纯配额非开关，改后重启生效 |
| `MANAGE_BYPASS` | **0（保持关）** | 管理 CAS 权威（preferences/profile 写口迁 CAS）+ 队列恢复轮询；**=1 时打开管理面并隐式启动例程/租约回收/早晚简报三块轮询**（即使 `ROUTINES_TICK` 等没写也会跑） | 与 TCK 无关的另一条线；demo 现无此行（关）。**审核②（2026-12-07）：=1 = 内部端点暴露面（管理/队列恢复轮询）+ "env 关、运行时开"不一致**，内测保持 0；例程/租约改用独立开关（下两行） | 误开 → `=0` 重启即回基线；已写入的管理数据保留（CAS 数据不回滚） |
| `ROUTINES_TICK` | **1（审核②后改为显式开）** | 例程驱动 60s tick（建了例程到点真执行；claimDue 锁内幂等 + routineTaskIdOf 确定性 id；周期 `ROUTINES_TICK_INTERVAL_MS` 默认 60s） | **cc 2026-12-07 决定：内测要例程真执行**；独立开关显式开，不必连带打开 `MANAGE_BYPASS=1`（TCK 预生成仍**不依赖**它，双门控 `TCK_CARD+TCK_PREGEN`） | 误开/需回滚 → `=0` 重启；已执行过的例程数据保留 |
| `TASK_REAPER_TICK` | **1（审核②后改为显式开）** | 任务租约 reaper 60s tick（无 actor 全表扫描回收过期租约；周期 `TASK_REAPER_TICK_INTERVAL_MS` 默认 60s） | **cc 2026-12-07 决定：内测要租约回收**；与 `MANAGE_BYPASS=1` 解耦，独立显式开 | 误开/需回滚 → `=0` 重启 |
| `LABEL_PRODUCER_ENABLED` | **1**（第 4 步，前三步观察通过后开） | TCK 素材四轴模型标签：只补规则为 `unknown` 的轴（规则轴不被覆盖）、最多 20 条、失败不影响生成；关 = 零模型调用、规则标签路径逐字不变 | labelProducer v5 已合 master（基线 09c0fc9）：独立留出集 31/32=96.9%（`evals/labels/cc-holdout.mjs`）、temp0×3 三指标全达标（物证 `evals/labels/`）、场景回归（真模型）开/关均 13 卡 0 问题（规则兜底基线 15 卡；见 `scripts/tck-scenarios.mjs` 双基线）；开 = 验证带标签的选题 prompt 与真实标注体验，风险低故放第 4 步 | `=0` → 零模型调用，回规则标签路径（关态与"不设"逐字等价）；无需清数据 |
| `TOMORROW_EXTRACT_MODEL` | **1（保持开）** | 聊天记忆抽取走真模型；关 = 只有少数固定句式（"记住：/我叫…"）能进候选，日常自述（"我搬到上海了"等）抽不到 | TCK 素材来自 conversation/memory 源，记忆素材质量直接影响卡片；env-registry 注明"内测建议开"；demo 现已是 `1`，且 `REAL_MODEL_ENABLED=1` + DeepSeek key 已配（前置 0 已核） | `=0` → 规则固定句式路径（行为不破坏，仅候选素材变少），重启生效 |

### C.2 运行时一致性核对（每步开/关后必查，防"env 关、运行时开"）

1. **四块轮询的运行时状态只有两个来源**：显式 env（`ROUTINES_TICK=1` / `TASK_REAPER_TICK=1` / `BRIEF_JOBS=1`）或 `MANAGE_BYPASS=1` 隐式全开。**内测正确形态（审核②）**：`MANAGE_BYPASS=0` + `ROUTINES_TICK=1` + `TASK_REAPER_TICK=1` → 例程/租约两块起、早晚简报不起、队列恢复轮询不起。**任何人在 demo 开 `MANAGE_BYPASS=1` 之前，必须先确认能接受管理面 + 这三块被联动拉起。**
2. **TCK 预生成的运行时状态** = `TCK_CARD=1` 且 `TCK_PREGEN=1`（双门控，`server/tck/pregenerate.mjs` 单测锁定）；与 `ROUTINES_TICK` 无关——**不要为了预生成去开例程 tick**。
3. **`LABEL_PRODUCER_ENABLED` 运行时状态** = env 值（`==='1'` 才调模型）；关态与"不设"逐字等价（零调用）。
4. **核对方法**：重启后看 3803 启动日志的四行启用声明——`[guardian] TCK 今日卡预生成已启用（TCK_PREGEN…）`、`例程驱动已启用（MANAGE_BYPASS/ROUTINES_TICK…）`、`任务租约回收已启用（MANAGE_BYPASS/TASK_REAPER_TICK…）`、`早晚简报调度已启用（MANAGE_BYPASS/BRIEF_JOBS…）`——并结合 4.2/4.3 接口探针。日志出现未预期的"已启用"行 = 不一致，立即按 C.1 回滚列处理。（`/api/health?detail=1` 的 release.cjs flags 列表不含 TCK 开关，不能作为 TCK 状态依据，见 4.1。）
   **D-P0 固化后一键核对**：`runtime-switches.ps1 -Check`（三段证据：进程 env / 启动日志 / 接口）；重启路径脚本自身也会打 `[runtime-switches]` 注入行、`[SWITCH-VERIFY]` 校验行（watchdog）/ `✅/❌ 运行态开关校验`（start-all、sync-demo），见 ⑥。

### C.3 与主单的关系

- 开关顺序在 ② 已定：`TCK_CARD → TCK_PREGEN → QA_CARD_V2`；本表补充**第 4 步 `LABEL_PRODUCER_ENABLED=1`**（前三步全过才开；开/关对比用 `scripts/tck-scenarios.mjs`，命令见 `evals/labels/README.md` §2.4）。
- 其余开关内测期口径（2026-12-07 审核②修正）：`MANAGE_BYPASS` 保持 **0**（内部端点不暴露）；`ROUTINES_TICK` / `TASK_REAPER_TICK` = **1**（cc 决定显式开，替代 `MANAGE_BYPASS=1` 联动）；`TCK_DAILY_LIMIT` 保持 12；`TOMORROW_EXTRACT_MODEL` 保持 1。
- 全关基线（2.0）存档仍以 4.2 探针为准；C.2 的运行时核对作为每步观察的一部分，不改数据、不改代码。

### C.4 `GUARDIAN_TOKEN`（内部端点令牌，2026-12-07 审核②追加）

| 项 | 内测正确值 | 说明 |
|---|---|---|
| 强度 | **强随机 ≥32 字符**（建议 64 位 hex：`openssl rand -hex 32`） | 禁止 `fixture-guardian-secret`、测试 fixture 值、任何人工可猜值 |
| 存放 | 主仓 `.env.local`（gitignored）；不进 git / 文档 / 日志 / 截图 | start-all / sync-demo：demo `.env.local` 优先，未配则回退主仓 `.env.local`；watchdog：读主仓 `.env.local`；routines-tick：env → 主仓 `.env.local`（可选 `C:\todaycap\.guardian-token`） |
| 保护对象 | `manage/recover`、`push/tick`、`nightly/rebuild`、`nightly/run`（middleware `internalGuardian`） | 与 `MANAGE_BYPASS` 无关：`MANAGE_BYPASS=0` 后这 4 个端点仍只认 token（fail-closed） |
| 验证 | 无 token / 错 token POST → **403 `guardian.forbidden`**；正确 token 才放行（仅内部调度方使用） | 不要用 curl 打印 token；核对只看长度/来源 |
| 轮换 | 改主仓 `.env.local` → 重启 3803 + 重启 watchdog / routines-tick（或等其下次读取） | 旧 token 立即失效（403 fail-closed），轮换窗口内内部调度短暂中断 |
| 为什么 | 公网（cpolar）可达，弱固定 token = 任何拿到仓库的人可触发夜间重写记忆等内部写口 | 见 `docs/plan/内测开关值-20261207.md` §2 / §6 |
