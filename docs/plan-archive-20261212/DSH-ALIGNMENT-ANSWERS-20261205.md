# 给 Claude 的对齐问题 · DSH 答复（2026-12-05）

> 对应 `docs/plan/DSH-ALIGNMENT-QUESTIONS-20261205.md` 14 条。只写事实与证据出处；需要人拍板处已标注【待主导】。
> 同时附上完整环境对 `claude/serene-dijkstra-vb1n9x` tip `d6f4feb` 的全量验证结果（见文末）。

## A. 线上实际状态

**A1. 公网部署（cpolar 那台）的存储与开关值**
- 部署形态：本机进程 + cpolar 隧道（`.env.local` 里 `TOMORROW_AUTHN_ORIGIN=https://34f35e6e.r16.cpolar.top`）。
- `STORE_BACKEND`：未在 `.env.local` 设置 → 代码默认 **sqlite**（`server/store/index.js`：非 `'json'` 即 sqlite）。`data/` 下 `app.sqlite`（811KB，含 -wal/-shm）为在用库；`app.db.json`（57KB）是早前 JSON 后端遗留，非在用。
- 各开关线上值（`.env.local` 实际内容 + 未设置项按代码默认，均为关 `'0'`）：
  `MANAGE_BYPASS=0`、`FEED_BATCHES=0`、`CARD_SCHEMA_V2=0`、`COLLECT_TYPES=0`、`GENERATE_BYPASS=0`、`TOMORROW_CHAT_TOOL_LOOP=0`、`REAL_MODEL_ENABLED=1`（**开**）、`TOMORROW_AUTHN_ENABLED=0`、`TOMORROW_BILLING_ENABLED=0`、`SCHEDULER_ENABLED=0`（未设置；见下注）。
- 另设置的项：`TOMORROW_DEMO_SESSION=1`、`DEEPSEEK_THINKING=1`、`DEEPSEEK_REASONING_EFFORT=high`、`TOMORROW_ASR_ENABLED=1`、`TOMORROW_TTS_ENABLED=1`、DEEPSEEK/DASHSCOPE/TAVILY/VOLC 密钥均已配置。
- release.cjs 实际输出：
  `[tomorrow-release] {"version":"7799b31","flags":{...全 false},"storage":{"backend":"sqlite","feedBatchesCursorSecret":false},"scheduling":{"schedulerEnabled":true,"manageRecoveryPolling":false}}`
- 注：release.cjs 的 `schedulerEnabled` 口径是 `!=='0'`（未设置算启用），而 docker-compose 默认 `SCHEDULER_ENABLED=0`、调度模块自身按 `==='1'` 判定——三个口径不一致，建议你统一（见 D-补充）。事实口径：`.env.local` 未设置 SCHEDULER_ENABLED。

**A2. 部署是否单实例**
- 是。证据：`docker-compose.yml` 单服务单容器（`container_name: today-replica`）；`railway.json` `numReplicas: 1`；本机即 cpolar 目标机（单进程）。`chat/turn.js` 的 `activeTurns` 是进程内 Set——当前部署形态下单进程保护成立；将来上多副本/多实例需把该保护外移（代码事实，你已指出）。

**A3. 服务进程 TZ 与用户**
- **系统时区不是 Asia/Shanghai**：本机 OS 时区 = `Pacific Standard Time (Mexico)`，**UTC-8**。这印证了你对"服务器本地时区 ≠ 业务时区"的担忧；`TOMORROW_BUSINESS_TZ` 默认北京是正确修法。
- 用户：`data/authn.sqlite` 不存在（AUTHN_ENABLED=0，走 demo 会话）→ 无法从账号库判定用户时区；当前唯一业务数据 owner 为 `night-a`（`data/memory.json`，7 条 facts）。【待主导】是否有非中国用户。

## B. 数据与评估资产

**B4. 40 例标注 / 26 例盲测存放位置**
- 本机仓库与 `C:\todaycap\` 下**未找到** 40/26 两份数据。已找到最接近的候选：`C:\todaycap\beta-regression\instance\evals\`（`planner-cases-v1.json`=**20 例** planner 用例、`baseline-results.json`=55KB、`scorer.mjs`、README×2）。40/26 很可能在 3701 实例或另一台机器。【待主导】给路径；仓库私有目录放不下敏感数据的话可放 `data/eval/`（gitignore）。

**B5. 「记忆 27 条正式 / 28 条候选」**
- 本机两处记忆库都不匹配：仓库 `data/memory.json` = 7 条 facts（owner `night-a`）；`C:\todaycap\beta-regression\data\memory.json` = 1 条（owner `own-d17676a7-…`）。"27/28" 在 `agent编排/target/ALIGN-前后端对齐度评估-v1.md` 里另有含义（78 条路由中 27 条被 UI 引用），与记忆条数无关。【待主导】指认账号与数据目录（大概率是 3701 实例）。

## C. 测试口径

**C6. manifest 三个数字各指什么**
- 都是 `scripts/p5-manifest.json` 的 `cases`（p5 清单用例锚），随提交演进（已用 git 逐一核实）：
  - `2793` = `6ccce36`（A3 动作审批落地时）的清单锚；
  - `2807` = `b8af518`（DSH 前端 2 件 +14 例）→ 2793+14；
  - `2825` = `00201de`（合入你的后端 3 项 +18 例）→ 2807+18。
- 以**当前 master 的 manifest 为准**（现在是 `2850`，= D1-D5 合并后）。另：你的分支 manifest `2857` 与完整环境真实 `# tests 2839` 差 **18**（与上轮 2852 vs 2834 的 +18 同一系统性偏差，疑似沙箱计数方法多算 18），建议用 `update-p5-manifest.cjs <真实数>` 重算。

**C7. 完整环境实测结果（本答复发出时）**
- cc 分支 tip `d6f4feb`：`npm run test:p5` → **# tests 2839 / # pass 2836 / # fail 3**，exit 1（失败名单见文末）；`node --test server/tomorrow/archtest/*.test.mjs` → **16 例，14 pass / 2 fail**。
- master `7799b31`（已合 D1-D5）：见文末，此前轮次已验证全绿；本答复发出前主树 manifest=2850 一致。

## D. 设计意图

**D8. 记忆抽取是否走计费**
- 代码事实：`chat/admission.js` 的抽取走 `judge/modelAccess.complete`（第 5 行 import，作为默认 transport），**不经过** `createProviderDispatch`（那是主回复 `reply.js` 的路径）→ 无 billing 预占。是否记入 usageLedger 取决于 `onUsage` 是否接到该路径（admission 侧未见接）。【待主导】确认"有意不计费"还是补上；代码侧我未改。

**D9. decide.js「零模型调用」红线长期性**
- 【待主导】。当前代码事实：decide.js 无模型调用；labelProducer 是旁路（`LABEL_PRODUCER_ENABLED='1'` 才调模型）。红线是否长期保持由主导定。

**D10. 压缩风格文件**
- 事实：`generate/service.js` 等为单行长行、无空格风格，与仓库内其他文件（有空格/换行）风格不同，无法从仓库判定人工还是工具产物。【待主导/原作者】确认；在确认前我按"不格式化、只做最小 diff"处理。

**D11. app/api 路由「在用/占位」清单（第一刀：主前端引用口径）**
- 主前端 `public/tomorrow.html` 只引用 3 个前缀：`/api/chat`、`/api/tasks`、`/api/tomorrow`（含其子路由）。
- 其余 38 个顶级目录（agent、agent-indicator、auth、automations、bff、browser、channels、config、connectors、conversations、devices、diag、diaries、feature-flags、files、generate、growth、health、mcp-servers、memories、messages、object-feedbacks、onboarding、ongoing-recommendations、ongoings、p5、phone、pricing、recording-notes、scheduled-actions、search、skills、state、today-pages、user-indicators、users、ws、admin）**主前端未引用**——其中一部分被其他页面（manage.html/batch-feed.html/collect-*.html）、测试或服务端互调使用，一部分疑似 today 逆向期占位/桩。
- 完整逐路由「在用/占位」清单（含测试与文档引用）我可以出，作为下一张卡交付。【待主导】确认是否要。

**D12. 前端主入口**
- **`public/tomorrow.html` 是主入口**。证据：`middleware.js` 把 `/tomorrow.html` 当作认证入口（未认证 302 到 /login，注释明说"authenticated entry"）；全部前端静态测试以它为准；登录页 next 指向它。
- `tomorrow-muse.html`：全仓库无任何页面链接到它（grep 全 public 无引用），是 1.5MB 独立展示页。冻结与否【待主导】拍板。

## E. 已知待办确认

**E13. 采集「探测异常显示 active+0」**
- **未修**。机制确认：`server/tomorrow/collect/h5Sources.js` 的 `safeCount` 吞掉 task/calendar 读面异常（try/catch 归零），随后 `status: owner ? 'active' : 'unavailable'` 照常输出 → 读面炸了也显示 `active + 0`。你修了日界、我修了日界，都没碰这个吞错。修法建议：safeCount 记录错误 → status 置 `'unavailable'` + note 透出原因（约 6 行 + 1 测试）。【待主导】批准后我出卡修。

**E14. PROGRESS.md 谁更新**
- 归口建议：推进/主导会话（AGENTS.md 分工：推进会话写文档）。DSH 不代写进度归口文档。你如有内容草稿我可以按你的口径落地。

---

## 附：完整环境验证结果（cc 分支 tip d6f4feb）

- 门禁：`p5 inventory verified: 337 files / 2857 cases`（cases 与真实数不符，见 C6）。
- `npm run test:p5`：`# tests 2839 / # pass 2836 / # fail 3`，exit 1。
- 失败名单（全部为架构台账类，沙箱缺依赖跑不到）：
  1. `五层回归：全局跨级依赖按逐边清单只减不增`（fiveLayers）——**新模块 `server/tomorrow/businessDay.js` 未归层**。修：在 fiveLayers 归层清单登记该文件（纯时间格式化助手，建议 `shared-contract`）。
  2. `all additions have responsibility and live source evidence`（layerReview）——**`server/tomorrow/presentation/atlas.js` 证据行陈旧**（你 8af357e 改过该文件，`layer-review.json` 钉的行号/文本没跟上）。修：更新该行 `evidenceLine/evidence`。
  3. `WIRE-E1-6 架构护栏`——同因（架构台账未跟上本轮新增/改动），修完 1、2 后应转绿。
- `node --test server/tomorrow/archtest/*.test.mjs`：16 例，**14 pass / 2 fail**（即上面前两条）。
- master `7799b31`（含 D1-D5 合并，manifest 2850）：此前轮次全量已验证（2850/2850 exit 0；本答复时主树工作区仅一行 manifest 换行差异）。
- 你的三轮功能代码本身（配额日界、chat 当前时间北京化、collect/状态/图谱日界、businessDay 统一模块）在完整环境**没有逻辑失败**——上述失败纯属登记台账未同步。
