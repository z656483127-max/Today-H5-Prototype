# 三份交接文档核对报告（handoff-docs，只读）

> **归档说明（cc 复核 ⑥，2026-12-08）**：本文件原为只读核对报告，存放于 `C:/todaycap/handoff-docs.md`，现归入仓库 `docs/plan/`。
> 正文按生成时点（基线 HEAD `d7b5a6e`）原样保留，文内链接是生成机器的绝对路径，仅供追溯；I-01（p5 门禁对平台 skip 的判定）
> 已在 67e3224 与后续白名单化中收敛，I-06（`agent-task-budget.json` 未进注销/导出）已在本轮补上，其余条目按当时结论阅读。
> **键数口径更新（2026-12-09）**：受管运行态清单已扩至 **28 键**；本文正文的 8/9/15 键等数字是 2026-12-08 基线快照，仅作追溯；
> 当前口径以 `docs/deployment-flags.md`、`docs/plan/内测开关值-20261207.md`、部署单 ⑥ 为准。

> 核对对象：① [HANDOFF-DSH-FULL-20261208.md](C:/Users/Administrator/Desktop/Today-H5-Prototype/docs/plan/HANDOFF-DSH-FULL-20261208.md)（68 行）② [DEV-PLAYBOOK-cc-20261208.md](C:/Users/Administrator/Desktop/Today-H5-Prototype/docs/plan/DEV-PLAYBOOK-cc-20261208.md)（106 行）③ [ENGINEERING-LIST-20261208.md](C:/Users/Administrator/Desktop/Today-H5-Prototype/docs/plan/ENGINEERING-LIST-20261208.md)（96 行）
> 代码基线：仓库 `C:\Users\Administrator\Desktop\Today-H5-Prototype`，HEAD `d7b5a6e`（2026-12-08 16:12 UTC，即三份文档所在提交），`git status` 干净；Windows + Node v24.14.0。
> 方式：读文档 → 读代码 → 跑只读门禁/离线测评/纯函数复现。**未改代码、未启动/重启任何服务、未动部署业务**（仅只读查看部署侧日志与进程状态）。

## 0. 一句话结论

三份文档与代码主体**一致**：4 个新能力（后台任务/主动开口影子/检查员/图谱自动生长+1 跳检索）的代码、开关名与默认值、测评脚本都能对上；6 条已知限制全部能在代码里定位；但**门禁有一处硬伤（P0）**：文档把「p5 3539 过 / 1 跳」当基线，实际 `npm run test:p5` 因这 1 条平台跳过而 **exit 1**；另有 10 处过期数字/约定缺口（见 §5）。

---

## 1. 已完成清单核对（文档 §1 ↔ 代码）

| # | 文档说法 | 代码核对 | 结论 |
|---|---|---|---|
| A0-1 调度内核 | `kernel/scheduler.js` `kernel/jobs.js`；archtest kernel.test | 两文件存在；[scheduler.js](C:/Users/Administrator/Desktop/Today-H5-Prototype/server/tomorrow/kernel/scheduler.js) 有车道/并发/超时/预算闸/审计，[jobs.js](C:/Users/Administrator/Desktop/Today-H5-Prototype/server/tomorrow/kernel/jobs.js) 登记 15 种作业（含 task.run / verify.check / proactive.shadow / memory.maintain）；`node --test server/tomorrow/archtest/*.test.mjs` = **20/20 通过**；`kernel-scheduler.test.mjs` 单独跑 7/7 | ✅ 一致 |
| A0-2 角色收敛 | 4 个角色、默认 flash+思考；单次抽取并入记忆管家 | [roleModel.js](C:/Users/Administrator/Desktop/Today-H5-Prototype/server/tomorrow/judge/roleModel.js) ROLES 恰为 chat / memory_steward / task_agent / verifier；默认 `FLASH_THINK`；`extract` 任务显式 `thinking:false`（文档已说明）。R1/R2 结果有本地产物：[x13-r1.json](C:/Users/Administrator/Desktop/Today-H5-Prototype/data/memory-bench/x13-r1.json) = 97/100、[x13-r2.json](C:/Users/Administrator/Desktop/Today-H5-Prototype/data/memory-bench/x13-r2.json) = 19/19；108/108 见 AGENT-ROLES 与 MEMORY-ARCH-V2（真模型结果，未复跑） | ✅ 一致（数字有产物） |
| A0-3 后台任务 | `agentTasks/*`、`application/agentTasks.js`、`capabilities/web-fetch`；think 12/12、flash 12/12；派活 28/28 | 目录/文件齐全；[agentTasks.js](C:/Users/Administrator/Desktop/Today-H5-Prototype/server/tomorrow/application/agentTasks.js):18 `TOMORROW_AGENT_TASKS==='1'`，[tools.js](C:/Users/Administrator/Desktop/Today-H5-Prototype/lib/tools.js):162 工具组按开关注入；[web-fetch/index.js](C:/Users/Administrator/Desktop/Today-H5-Prototype/server/tomorrow/capabilities/web-fetch/index.js):80-85 按响应头/`<meta charset>` 解码（gbk→gbk）；URL 归一化去 `#片段` 见 [executor.js](C:/Users/Administrator/Desktop/Today-H5-Prototype/server/tomorrow/agentTasks/executor.js):16-20。测评脚本 6 例×2 配置×k=2=24 行（每档 12），派活 14 例×k=2=28（分母与文档一致；真模型结果未复跑） | ✅ 一致 |
| A2 主动开口·影子 | `readModels/proactiveShadow.js`、`application/proactiveShadow.js`；模型 18/18 vs 规则 5/9、误发 0 | 两文件存在；[application/proactiveShadow.js](C:/Users/Administrator/Desktop/Today-H5-Prototype/server/tomorrow/application/proactiveShadow.js):10 `TOMORROW_PROACTIVE_SHADOW==='1'`，只 `appendShadowLog` 不发；节流 `SHADOW_REJUDGE_MS=1h` + `no_signal/unchanged`（:28-35）；用例 9 个×k=2=18 行、规则基线 `ruleSpeak` 计数=5/9（用例内写死，结构可核对） | ✅ 一致（真模型结果未复跑） |
| A4 检查员 | `readModels/verifier.js`；12/12、误报 0、漏报 0；只记录 | [verifier.js](C:/Users/Administrator/Desktop/Today-H5-Prototype/server/tomorrow/readModels/verifier.js):1-2 明确「只记录、不拦截」；[agentTasks.js](C:/Users/Administrator/Desktop/Today-H5-Prototype/server/tomorrow/application/agentTasks.js):61-68 仅在「后台任务成功交卷」后 `runJob('verify.check')`；用例 6 个×k=2=12 行 | ✅ 一致（真模型结果未复跑） |
| 复盘 | web-fetch charset、影子节流 | 同上，均已落实到代码 | ✅ 一致 |
| B0 漏召回 | 无检索注 103/119 → 带注 115/119；真漏 2 题；基准无图谱可救题 | `node evals/memory/recall-offline.mjs` 本机复现 **103/119（caseRecall 0.866）**；`mem-single-011`/`mem-multi-020` 等题在 [cases.json](C:/Users/Administrator/Desktop/Today-H5-Prototype/evals/memory/cases.json) 中都能找到（`mem-abstain-001`、`mem-update-013`、`mem-single-011`、`mem-multi-020`）；115/119 需 gloss 缓存，缓存不在仓库（§7）。B0「无图谱能救的题」是归因结论，无法代码验证 | ✅ 103/119 复现；115/119 不可复现（预期） |
| B3 图谱自动生长 | `memory/relationExtract.js`、`maintenance.js`、`chat/admission.js`；38/38 | [relationExtract.js](C:/Users/Administrator/Desktop/Today-H5-Prototype/server/tomorrow/memory/relationExtract.js) 有 `mentionsPerson` 闸门、`parseRelations` 白名单、`relationEdges`、亲属同义叫法、只认「我→人」；[admission.js](C:/Users/Administrator/Desktop/Today-H5-Prototype/server/tomorrow/chat/admission.js):208-227 同一次 `memory.maintain` 调用内写 relationGraph；[maintenance.js](C:/Users/Administrator/Desktop/Today-H5-Prototype/server/tomorrow/memory/maintenance.js):28,44 提示词/解析已合并。**闸门 5% 可复现：1500 句干草放行 76 句 = 5.07%**（与文档 76/5% 完全一致）；`run-relation-eval` 用例 19 个×k=2=38 行（10 正×2=20、9 负×2=18，与「该抽 20/20、不该抽 18/18」分母一致） | ✅ 一致（38/38 真模型结果未复跑） |
| B4 检索 1 跳 | `memory/retrieve.js` R1b、`chat/context.js`；1 跳 4/4 vs 无图谱 0/4 | [retrieve.js](C:/Users/Administrator/Desktop/Today-H5-Prototype/server/tomorrow/memory/retrieve.js):43-54 R1b：名字/叫法 ≥2 字、按二字词贴近度排序、最多 3 条；[context.js](C:/Users/Administrator/Desktop/Today-H5-Prototype/server/tomorrow/chat/context.js):65-71 从 relationStore 组 `personNodes`，:111 传入检索。**纯函数复现 4/4 PASS、基线 0/4**（与文档一致） | ✅ 一致（可离线复现） |
| 数据权利 | 导出加关系图谱；注销清除 relations / verifier / shadow / agent-tasks | [export/route.js](C:/Users/Administrator/Desktop/Today-H5-Prototype/app/api/tomorrow/export/route.js):144-193 导出 `relations` 与 `agentTasks`；[ownerPurge.js](C:/Users/Administrator/Desktop/Today-H5-Prototype/server/tomorrow/application/ownerPurge.js):36-38 清 verifier/proactive-shadow/agent-tasks；[admin.js](C:/Users/Administrator/Desktop/Today-H5-Prototype/server/tomorrow/application/admin.js):289-297 清 relations；导出测试 `route.test.mjs` 实跑 **5/5** | ✅ 一致（但见 §5-I06：预算域漏登记） |

---

## 2. 开关打开顺序核对（文档 §2）

### 2.1 开关名与默认值（env-registry ↔ 代码）

| 顺序 | 开关 | env-registry 默认 | 代码判定 | 一致？ |
|---|---|---|---|---|
| 1 | `TOMORROW_AGENT_TASKS` | `"0"`（[env-registry.json](C:/Users/Administrator/Desktop/Today-H5-Prototype/docs/env-registry.json):594-598） | `env.TOMORROW_AGENT_TASKS === '1'`（application/agentTasks.js:18） | ✅ |
| 2 | `TOMORROW_VERIFIER` | `"0"`（:1161-1165） | `env.TOMORROW_VERIFIER === '1'`（application/agentTasks.js:15） | ✅ |
| 3 | `TOMORROW_PROACTIVE_SHADOW` | `"0"`（:1056-1060） | `env.TOMORROW_PROACTIVE_SHADOW === '1'`（application/proactiveShadow.js:10） | ✅ |
| 4 | `TOMORROW_RELATION_EXTRACT` | `"0"`（:1104-1110） | `env.TOMORROW_RELATION_EXTRACT === '1'`（chat/admission.js:209） | ✅ |
| 回退 | `TOMORROW_MEMORY_POSTTURN_MERGED` | `"1"`（:971-977） | `==='0'` 时退回两次独立调用且**不抽关系**（admission.js:287-292） | ✅（与限制一致） |

> 四个开关都在 registry 中 `documented:true`、带 `default`；registry 整体 **177 变量按名字有序**、56 个 feature-flag 全部有 default（脚本校验通过）。排序规则 `_` 在大写字母后也正确（`TOMORROW_RELATIONS_PATH` 在 `TOMORROW_RELATION_EXTRACT` 前）。

### 2.2 测评脚本/命令/过关线（文档 §2 ↔ 仓库）

| 步 | 文档命令 | 脚本存在/参数 | 过关线是否可从输出判定 | 结论 |
|---|---|---|---|---|
| 1 | `run-task-agent-eval --k=2` + `run-delegate-eval --k=2` | [run-task-agent-eval.mjs](C:/Users/Administrator/Desktop/Today-H5-Prototype/evals/agents/run-task-agent-eval.mjs)（6 例×2 配置，支持 `--k`，沙箱可加 `--proxy-dns`）；[run-delegate-eval.mjs](C:/Users/Administrator/Desktop/Today-H5-Prototype/evals/agents/run-delegate-eval.mjs)（14 例，`--k`） | 输出「过关 X/12」与「X/28」 | ✅ 命令正确 |
| 2 | `run-verifier-eval --k=2` | [run-verifier-eval.mjs](C:/Users/Administrator/Desktop/Today-H5-Prototype/evals/agents/run-verifier-eval.mjs)（6 例×2=12，默认 k=2） | 输出「误报 N / 漏报 N」 | ✅ |
| 3 | `run-proactive-eval --k=2` | [run-proactive-eval.mjs](C:/Users/Administrator/Desktop/Today-H5-Prototype/evals/agents/run-proactive-eval.mjs)（9 例×2=18，默认 k=2） | 输出「模型 18/18、规则基线 5/9、不该说却说」 | ✅ |
| 4 | `run-relation-eval --k=2` + R1/R2 全量 | [run-relation-eval.mjs](C:/Users/Administrator/Desktop/Today-H5-Prototype/evals/agents/run-relation-eval.mjs)（19 例×2=38，默认 k=2；1 跳 4 例不调模型）；R1/R2 命令在 [DSH-记忆基准复测-20261208.md](C:/Users/Administrator/Desktop/Today-H5-Prototype/docs/plan/DSH-记忆基准复测-20261208.md):12-20 | 输出「抽取 38 行 + 1 跳 4 行」；R1/R2 由 run-memory-bench 输出 | ✅ |
| 环境 | `REAL_MODEL_ENABLED=1 DEEPSEEK_API_KEY=…`；任务执行者加 `--proxy-dns` | 各脚本自设 `REAL_MODEL_ENABLED ||= '1'`，需 DeepSeek key；`--proxy-dns` 仅 task-agent 脚本有 | — | ✅ 说明正确 |

### 2.3 「开」的实际部署状态（重要，文档未写全）

- 部署清单 [runtime-switches.json](C:/Users/Administrator/Desktop/Today-H5-Prototype/scripts/ops/runtime-switches.json):6-16 已是 **9 键**，含 `TOMORROW_AGENT_TASKS=1`；[runtime-switches-defaults.test.mjs](C:/Users/Administrator/Desktop/Today-H5-Prototype/scripts/ops/runtime-switches-defaults.test.mjs):31-36 断言「9 键不多不少」。
- 但主仓 `.env.local` 只有 8/9 个键：**缺 `TOMORROW_AGENT_TASKS`**（仅判存在性，未读值）；`D:\chatgpt today验证路径\demo-acceptance\.env.local` 里有 `=1`。
- 部署侧证据：
  - 2026-12-08 06:07-06:13（PST，日志时间）`sync-demo` 注入 **9 键 PASS**（pid=12072，`C:\todaycap\logs\sync-demo.log`）；
  - 之后 watchdog 于 06:31 / 06:39 / 07:39（PST）三次拉起，注入并校验的都是 **8 键**（`C:\todaycap\beta-watch\watch.log`、`C:\todaycap\logs\runtime-switches.verify.log`，末次 pid=49656）；当时主仓 master 的 `runtime-switches.ps1` 仍是 8 键版（9 键提交 `d79d9fc` 07:52 PST 才合入 master）。
  - 当前 3803 进程 pid=13368 启动于 07:42 PST（仍早于 merge），所以**开关 1 是否真的注入到线上进程，未确认**；需 DSH 重启后跑 `runtime-switches.ps1 -Check` 期望 9 键再算数。这属于文档 §2「逐个打开」的执行步骤，不是文档口径错误，但**不能仅凭清单认为已生效**。

---

## 3. DSH 待办逐条现状（文档 §3）

| 待办 | 现状核对 | 证据 |
|---|---|---|
| A1 主控思考 vs 不思考（R1/R2） | **未跑**：docs 中只有待办行（ENGINEERING-LIST:10），无结果；仓库无专门 A1 脚本，但可用 `TOMORROW_ROLE_MODELS` 覆盖 chat 角色 + `run-memory-bench.mjs` 跑（bench-worker 走真实 chat 路由） | run-memory-bench 会 spawn bench-worker（env 透传）；roleModel 支持按角色/任务覆盖 |
| A5 预算闸 | **部分**：`agentTaskBudget.installAgentTaskBudgetGate()` 只拦截 `task.run`（[agentTaskBudget.js](C:/Users/Administrator/Desktop/Today-H5-Prototype/server/tomorrow/budget/agentTaskBudget.js):168-183），预算账只对账 task 的 usage.tokens；`proactive.shadow` / `verify.check` / 关系抽取**既不过预算闸，也不进 usage 账**（`recordUsage` 只在 [chat/turn.js](C:/Users/Administrator/Desktop/Today-H5-Prototype/server/tomorrow/chat/turn.js):49 记 chat） | 与 HANDOFF §3.3「#14 已覆盖 task.run；确认 shadow/verify/关系抽取都计入」完全对应——目前是**未完成项**，不是文档错误 |
| C0 存储盘点 | **未出表**：三份文档/plan 目录均无 C0 清单；但线上数据可盘点：`C:\todaycap\view-data` 共 **33 个文件**（28 个 JSON 域 + app.sqlite/-wal/-shm + memory.json.fts.sqlite + store.json 等），其中新域 `agent-tasks.json` 29,046B、`relations.json` 4,134B、`agent-task-budget.json` 350B；`verifier-log.json`/`proactive-shadow.json` 尚未生成（对应开关关） | 只读列目录 |
| B1 前置（DashScope key / 向量测量） | **工具齐、未跑**：[embed-cache.mjs](C:/Users/Administrator/Desktop/Today-H5-Prototype/evals/memory/embed-cache.mjs) 存在；`recall-offline.mjs` 支持 `--embed=… --vk=8`（[recall-offline.mjs](C:/Users/Administrator/Desktop/Today-H5-Prototype/evals/memory/recall-offline.mjs):3,17-19）；仓库无 embed 缓存/结果。**本机 `.env.local` 已有 `DASHSCOPE_API_KEY`（仅确认存在，未读值）**——DSH 现在就能本地跑，但要花 DashScope 额度；向量未接进检索（[fusion.js](C:/Users/Administrator/Desktop/Today-H5-Prototype/server/tomorrow/memory/fusion.js):4 向量权重 0 退化，无 `memory.embed` 作业） | 与 HANDOFF §5「已提交但未跑」一致 |
| 漏召回（B0） | 103/119 已复现；真漏 2 题 case 存在；115/119 需 gloss 缓存（未入库，可再生）。**基准里无图谱能救的题**是归因结论，不能只读验证 | 见 §1 B0 行 |
| 旧分支 | **未执行**：远端仍有 **19 个** `gpt/*`+`muse/*` 分支（全部已并入 master，`git branch -r --merged origin/master` 19/19）；`archive/*` 标签 **0 个**；本地另有 10 个 `dsh/*` + 1 个 `gpt/judge-features-review`。文档说「18 个旧分支待删」——实际数 19，且删除/打归档标签尚未做 | `git branch -r`、`git tag -l 'archive/*'` |
| （附）p5 平台差 1 条 | [DSH-TASKS-20261208.md](C:/Users/Administrator/Desktop/Today-H5-Prototype/docs/plan/DSH-TASKS-20261208.md):20 的 #11 仍未关：Windows 上 1 条 POSIX-only 测试被跳过（`dataPermissions.test.mjs:23 skip:!posix`），Linux 上 1 条 Windows-only 测试被跳过（`owner-slots.test.mjs:42`），两平台 total=3540/pass=3539/skip=1，但 p5 脚本要求 skip=0——见 I-01 | 实测 |

---

## 4. 已知限制代码核对（文档 §5 / ENGINEERING-LIST「已知限制」）

| 限制 | 代码核对 | 结论 |
|---|---|---|
| 后台任务进程重启只标「中断」并回报，不自动重跑 | [agentTasks/store.js](C:/Users/Administrator/Desktop/Today-H5-Prototype/server/tomorrow/agentTasks/store.js):167-175 `failStale`（25 分钟阈值，error.code='interrupted'）；[application/agentTasks.js](C:/Users/Administrator/Desktop/Today-H5-Prototype/server/tomorrow/application/agentTasks.js):42-44 在 create/list 时 sweep 并回报；无自动重跑代码 | ✅ 真有 |
| 影子节流记忆在进程内，多进程各算一次 | [application/proactiveShadow.js](C:/Users/Administrator/Desktop/Today-H5-Prototype/server/tomorrow/application/proactiveShadow.js):29 `const lastSeen = new Map()` 模块级内存，无外部持久化 | ✅ 真有 |
| 图谱：删单条记忆/说「忘掉某人」边不联动失效；同人换叫法覆盖 label、不同层次旧边不合并；`POSTTURN_MERGED=0` 不抽关系；规则闸门约 5% 且漏无称谓直呼名字 | deleteMemory（[application/memory.js](C:/Users/Administrator/Desktop/Today-H5-Prototype/server/tomorrow/application/memory.js):33）不触碰 relationStore；relation revoke 只从关系页 API [relations/route.js](C:/Users/Administrator/Desktop/Today-H5-Prototype/app/api/tomorrow/relations/route.js):78 调用；[relationGraph.js](C:/Users/Administrator/Desktop/Today-H5-Prototype/server/tomorrow/relationGraph.js):95-113 `sameEdge` 含 depth（不同层不合并）、`if (b.label) old.label=...` 最新覆盖；admission.js:287-292 回退分支不调 maintainMemory；闸门复现 **76/1500=5.07%**，`mentionsPerson('王丽明天来')===false`（无称谓直呼名字漏掉） | ✅ 全部真有（含数字） |
| 检查员只看后台任务报告 | [readModels/verifier.js](C:/Users/Administrator/Desktop/Today-H5-Prototype/server/tomorrow/readModels/verifier.js):1-2 注释与 prompt 只处理 report/evidence；唯一调用点 agentTasks.js:61-68 仅后台任务成功交卷 | ✅ 真有 |
| 向量测量工具已提交但未跑（无 DashScope key） | `embed-cache.mjs`/`recall-offline --embed` 存在；无 embed-cache.json；仓库无向量接线。**注意**：当前本机 `.env.local` 已有 DashScope key（cc 的云环境缺 key，不代表 DSH 本机缺） | ✅ 工具在/未跑；key 状态需按环境区分 |

---

## 5. 不一致清单（按严重度）

### I-01【P0】`npm run test:p5` 实际 exit 1，但文档把「p5 3539 过 / 1 跳」当绿灯基线

- 文档说法：
  - [HANDOFF §1 门禁基线](C:/Users/Administrator/Desktop/Today-H5-Prototype/docs/plan/HANDOFF-DSH-FULL-20261208.md):25「p5 3539 过 / 1 跳（Windows 专用）；archtest 20/20；fiveLayers 20/31；隔离 unchanged；TCK 0 问题」。
  - [DEV-PLAYBOOK §3](C:/Users/Administrator/Desktop/Today-H5-Prototype/docs/plan/DEV-PLAYBOOK-cc-20261208.md):47「run-p5 在 Linux 有 1 个 Windows 专用 skip … 属正常，看 pass 数与 manifest 一致即可」。
  - [ENGINEERING-LIST 复盘](C:/Users/Administrator/Desktop/Today-H5-Prototype/docs/plan/ENGINEERING-LIST-20261208.md):61 更旧：「p5 3532 过 / 1 跳」。
- 实测（HEAD d7b5a6e，Windows，Node v24.14.0）：
  ```
  node scripts/run-p5.cjs
  # tests 3540 / pass 3539 / fail 0 / skipped 1
  → stderr: p5 incomplete/failed/skipped cases
  → exit code 1
  ```
  跳过的是 `server/tomorrow/dataPermissions.test.mjs:23`（POSIX-only，Windows skip）；Linux 上换成 `owner-slots.test.mjs:42`（Windows-only）被跳过，所以两平台都是 3540/3539/1。
- 根因：[scripts/run-p5.cjs](C:/Users/Administrator/Desktop/Today-H5-Prototype/scripts/run-p5.cjs):6 同时要求 `# pass === manifest.cases`、`# skipped === 0`、`# tests === manifest.cases`；而 [p5-manifest.json](C:/Users/Administrator/Desktop/Today-H5-Prototype/scripts/p5-manifest.json):858 的 `cases=3539` 是按 pass 数锚的，total tests 是 3540 → 这 1 条平台跳过必然让脚本抛错。文档的「1 跳属正常」只在裸 `node --test` 口径成立，`npm run test:p5` 口径不成立。
- 影响：HANDOFF §6 / PLAYBOOK §4 的「四道门禁一条龙」第一条就会失败；DSH-TASKS #11 本就把它列为待办（「p5 清单平台差 1 条核对」），但 HANDOFF-FULL §3 的 DSH 待办清单没提 #11。
- 建议：在 `run-p5.cjs` 允许「已知平台 skip」（例如断言 `pass===cases`、`fail===0`、`skipped===expectedSkip`、`tests===cases+expectedSkip`），或把 manifest 锚改为总用例数并显式维护 skip 期望；同时把 HANDOFF 的「门禁基线」改成「裸 node --test 口径」并补 #11。

### I-02【P1】ENGINEERING-LIST 与 env-registry 里的图谱测评数字过期（32/32、3/3）

- [ENGINEERING-LIST:28](C:/Users/Administrator/Desktop/Today-H5-Prototype/docs/plan/ENGINEERING-LIST-20261208.md):28 B3 行「抽取测评 32/32、误连 0」；同文件 :89 交叉验证已写「复测 **38/38**（新增 3 道泛称负例）」；[HANDOFF §1](C:/Users/Administrator/Desktop/Today-H5-Prototype/docs/plan/HANDOFF-DSH-FULL-20261208.md):21 也是 38/38。
- [ENGINEERING-LIST:29](C:/Users/Administrator/Desktop/Today-H5-Prototype/docs/plan/ENGINEERING-LIST-20261208.md):29 B4 行「1 跳集 3/3 vs 0/3」；同文件 :92 与 HANDOFF:22 是 **4/4 vs 0/4**（本机已复现 4/4）。
- [env-registry.json](C:/Users/Administrator/Desktop/Today-H5-Prototype/docs/env-registry.json):1108 `TOMORROW_RELATION_EXTRACT` 描述仍写「测评 32/32、1 跳 3/3 vs 基线 0/3」。
- 建议：统一成 38/38、4/4 vs 0/4（或注明「初测 32/32；复测 38/38」）。

### I-03【P1】开关 1（后台任务）部署生效状态未确认；主仓 `.env.local` 缺第 9 键

- 文档 [HANDOFF §2](C:/Users/Administrator/Desktop/Today-H5-Prototype/docs/plan/HANDOFF-DSH-FULL-20261208.md):31 行 1 说「`TOMORROW_AGENT_TASKS=1`（#14 已在清单）」；清单确实有（runtime-switches.json 9 键、测试断言 9 键）。
- 但实测部署侧：主仓 `.env.local` **只有 8 个**对应键（缺 `TOMORROW_AGENT_TASKS`，仅检查键名存在）；watchdog 06:31/06:39/07:39 三次拉起注入的都是 **8 键**；当前 3803 进程 07:42 启动，早于 9 键 helper 合入 master（07:52），**进程注入层未确认含第 9 键**。demo `.env.local` 有 `=1`，Next 也可能自行加载，但不能据此认定生效。
- 另外 [内测开关值-20261207.md](C:/Users/Administrator/Desktop/Today-H5-Prototype/docs/plan/内测开关值-20261207.md):82 声称「主仓 .env.local 9 键值 = §1」，与实测 8 键不符（该文件不在本次三份文档内，但会影响 §2 执行）。
- 建议：DSH 按部署单重启 3803 → `runtime-switches.ps1 -Check` 期望 **PASS 9 键** → 再按 §2 观察；同时修主仓 `.env.local` 或确认 watchdog 使用 repo 最新 helper。

### I-04【P2】roleModel 把 A2/A4 的角色标为 `stage:'planned'`，与「已上、已测评」矛盾

- 文档：[HANDOFF §1](C:/Users/Administrator/Desktop/Today-H5-Prototype/docs/plan/HANDOFF-DSH-FULL-20261208.md):17-18 说 A2 影子、A4 检查员「已上（默认关）」并给出测评结果。
- 代码：[roleModel.js](C:/Users/Administrator/Desktop/Today-H5-Prototype/server/tomorrow/judge/roleModel.js):9 注释「规划中（stage=planned）的角色未测评、任何代码不得调用」；但 `chat.proactive` 任务与 `verifier` 角色都是 `stage:'planned'`（:19,:32），而 [proactiveShadow.js](C:/Users/Administrator/Desktop/Today-H5-Prototype/server/tomorrow/readModels/proactiveShadow.js):38、[verifier.js](C:/Users/Administrator/Desktop/Today-H5-Prototype/server/tomorrow/readModels/verifier.js):22 实际在调用它们。全仓无 stage 强制检查。
- 建议：把已测评/已上的 `chat.proactive`、`verifier` 改成 `stage:'live'`（或在注释里定义 stage 的准确含义），避免后续误判「不得调用」。

### I-05【P2】ENGINEERING-LIST B3 行把「删除/过时同步失效」写成已交付范围，但代码未做

- [ENGINEERING-LIST:28](C:/Users/Administrator/Desktop/Today-H5-Prototype/docs/plan/ENGINEERING-LIST-20261208.md):28 B3 内容含「删除/过时同步失效」，状态 ✅。
- 代码：B3 只做 upsert（[relationGraph.js](C:/Users/Administrator/Desktop/Today-H5-Prototype/server/tomorrow/relationGraph.js):97-114），记忆删除/过时（deleteMemory、supersede）不调用 relation revoke；revoke 仅关系页 API 手动删边。HANDOFF §5 与 ENGINEERING-LIST「已知限制」已承认「边不联动失效」。
- 建议：把 B3 行改成「写入/覆盖 label 已上；删除联动未做（已知限制）」，或补实现。

### I-06【P2】新 JSON 域 `agent-task-budget.json` 未进注销清除/导出/C0 清单（违反 §6 约定）

- 约定：[HANDOFF §6](C:/Users/Administrator/Desktop/Today-H5-Prototype/docs/plan/HANDOFF-DSH-FULL-20261208.md):62「新 JSON 域进注销清除与导出」；C0 待办（:42）点名 relations/agent-tasks/proactive-shadow/verifier-log 四个新域。
- 实测：[agentTaskBudget.js](C:/Users/Administrator/Desktop/Today-H5-Prototype/server/tomorrow/budget/agentTaskBudget.js):36-38 新增 `agent-task-budget.json`（按账号+业务日的次数/token 账本），但：
  - [ownerPurge.js](C:/Users/Administrator/Desktop/Today-H5-Prototype/server/tomorrow/application/ownerPurge.js):10-40 的 jsonDomains 无它；
  - [admin.js](C:/Users/Administrator/Desktop/Today-H5-Prototype/server/tomorrow/application/admin.js):240-297 的 PURGE_JSON_DOMAINS 无它；
  - 导出块无它；C0 清单也不提它。
- 影响：销号后该 actor 的预算账残留（虽然只是计数，但属个人用量数据）；与「新域必须登记」约定不符。
- 附：`verifier-log.json`、`proactive-shadow.json` 已在注销清除中，但**不在导出**里（导出只加了 relations 与 agent-tasks）——三份文档只承诺「导出加关系图谱」，若按 §6 字面约定也算缺口，建议明确「审计日志不导出」或补导出。
- 建议：把 agent-task-budget 加入 purge 清单（并考虑导出/C0），或注明其豁免与理由。

### I-07【P2】「卡片带关系叫法」实际被 `TCK_SOURCE_RELATIONS=1` 开关挡着，默认关且部署未开

- [ENGINEERING-LIST:95](C:/Users/Administrator/Desktop/Today-H5-Prototype/docs/plan/ENGINEERING-LIST-20261208.md):95 交叉验证「展示」维度处理：卡片带关系叫法。
- 代码：[server/tck/sources/relations.mjs](C:/Users/Administrator/Desktop/Today-H5-Prototype/server/tck/sources/relations.mjs):1-3,14-29 确实把 `edge.label` 拼进卡片素材（`我 → 王丽（老婆 · 事实 · 核心…）`），但 :38 `enabled: env[TCK_SOURCE_RELATIONS] === '1'`，即**默认关**；仓库与 demo `.env.local` 均未开；env-registry 只有 `TCK_SOURCE_<CONNECTOR_ID>` 前缀族（:1247-1251），没有单列该键。
- 影响：代码算「已实现」，但线上今天卡片看不到关系叫法；文档没说它受哪个开关控制。
- 建议：文档补充「TCK_SOURCE_RELATIONS=1 才展示」，或评估是否默认开。

### I-08【P2】旧分支数量 18 vs 实际 19；归档/删除未执行

- [HANDOFF §7](C:/Users/Administrator/Desktop/Today-H5-Prototype/docs/plan/HANDOFF-DSH-FULL-20261208.md):68「18 个旧分支待删」；[PLAYBOOK §7](C:/Users/Administrator/Desktop/Today-H5-Prototype/docs/plan/DEV-PLAYBOOK-cc-20261208.md):96「2026-12-08 打归档标签 archive/… 后删除」。
- 实测：远端 `origin/gpt/*` + `origin/muse/*` 共 **19 个**，全部已 merged 到 master；`git tag -l 'archive/*'` = **0**；说明打标签/删除尚未做（与「待删」一致，但数量对不上，且 19 个都可安全删）。
- 建议：以实际 19 个为准；执行归档标签+删除后回填文档。

### I-09【P3】`one-test.cjs` 在 Node 24 下默认不打印汇总（文档说会打印）

- [PLAYBOOK §4](C:/Users/Administrator/Desktop/Today-H5-Prototype/docs/plan/DEV-PLAYBOOK-cc-20261208.md):51「单跑测试…只打印汇总和失败行」。
- 实测：`node scripts/dev/one-test.cjs server/tomorrow/kernel-scheduler.test.mjs` → exit 0 但**无输出**；加 `--full` 才看到 7/7。原因：[one-test.cjs](C:/Users/Administrator/Desktop/Today-H5-Prototype/scripts/dev/one-test.cjs):11 的过滤正则按 TAP（`# pass`）写，而 Node 24 默认 spec reporter 输出 `ℹ pass`，且未像 run-p5 那样传 `--test-reporter=tap`。
- 建议：脚本加 `--test-reporter=tap`，或正则兼容 `ℹℹ (pass|fail)`。

### I-10【P3】Playwright「环境里已装」在本仓库不成立

- [PLAYBOOK §4](C:/Users/Administrator/Desktop/Today-H5-Prototype/docs/plan/DEV-PLAYBOOK-cc-20261208.md):57「截图用 Playwright（环境里已装，`require('playwright')` 直接用）」。
- 实测：仓库无 `node_modules/playwright`、package.json 无依赖，`require.resolve('playwright')` 失败（`C:\Users\Administrator\AppData\Local\ms-playwright` 只有浏览器缓存）。DSH 侧有 Playwright MCP 可用，但 cc 描述的本机/云会话环境不适用于此仓库。
- 建议：改成「DSH 用 Playwright MCP/自备安装」，或把 playwright 列为 devDependency。

### I-11【P3】「过时+关系合并 9/9」没有可复跑的脚本/用例

- [ENGINEERING-LIST:90](C:/Users/Administrator/Desktop/Today-H5-Prototype/docs/plan/ENGINEERING-LIST-20261208.md):90 交叉验证「过时判断 + 关系同一次调用（真模型×3）9/9」。
- 仓库里 [run-relation-eval.mjs](C:/Users/Administrator/Desktop/Today-H5-Prototype/evals/agents/run-relation-eval.mjs) 只覆盖「关系+检索注合并」（p1/p3 wantGloss），[run-steward-eval.mjs](C:/Users/Administrator/Desktop/Today-H5-Prototype/evals/agents/run-steward-eval.mjs) 覆盖过时（8 例）和标签/复核，但没有「过时+关系同一次调用 3 例×3」的用例集。这次 9/9 是一次性真模型验证，DSH 无法按仓库复现。
- 建议：把该 3 例用例并入 run-relation-eval 或新脚本，否则 DSH 侧 R1/R2 复测无法核对这条。

### I-12【P3】HANDOFF §3.3 的 A5 措辞易误读（现状：只有 task.run 计入）

- [HANDOFF:41](C:/Users/Administrator/Desktop/Today-H5-Prototype/docs/plan/HANDOFF-DSH-FULL-20261208.md):41「A5 预算闸：#14 已覆盖 task.run；确认 proactive.shadow、verify.check、记忆维护多出的关系抽取都计入」。
- 实测：前一句成立（agentTaskBudget 只拦/记 task.run）；后一句是**待做的确认项**，当前代码里 shadow/verify/关系抽取确实**不计入**（§3 表已列，属 DSH #12 未完成）。文档把它放在「DSH 待办」下没问题，但读快容易当成「已经覆盖」。
- 建议：改成「#14 只覆盖 task.run；其余纳入是 #12/A5 待办」。

> 另有非文档错误的实测差异（不计入不一致，供 DSH 参考）：
> - `npm run test:p5` 与裸 `node --test` 口径不同（I-01）；
> - `p5-isolation-check.mjs` 只核对主库 unchanged，**不看 p5 是否通过**（其内部 `p5Status:1` 仍 exit 0）——文档把它列为门禁时未说明这点；
> - 部署 watchdog 重启用的是主仓 helper，master 合并前会回退到 8 键（I-03）。

---

## 6. 工具/约定核对（文档 §6 + PLAYBOOK §2/§4/§6）

| 约定 | 核对结果 |
|---|---|
| `scripts/dev/one-test.cjs <file.test.mjs> [--full]` | 存在，可跑；但默认输出问题见 I-09 |
| `scripts/dev/fix-layer-evidence.mjs` | 存在；只修行号、MISSING 列表（[脚本](C:/Users/Administrator/Desktop/Today-H5-Prototype/scripts/dev/fix-layer-evidence.mjs)）；本次未执行（会写 layer-review，遵守只读） |
| 四道门禁命令 | 文件都在：`npm run test:p5`（✗ 见 I-01）、`node --test server/tomorrow/archtest/*.test.mjs`（✅ 20/20）、`fiveLayers.mjs --target`（✅ 20/31，exit 0）、`p5-isolation-check.mjs`（✅ unchanged=true，exit 0，但内部 p5Status=1）、`tck-scenarios.mjs`（✅ 规则兜底 6 包/15 卡/0 问题；真模型基线 6 包/13 卡/0 问题——「模糊半句」allowEmpty 包按设计 0 卡，脚本内置双基线校验） |
| 合并冲突常见文件 | `scripts/p5-manifest.json`（184 次提交）、`archtest/layer-review.json`（68）、`docs/env-registry.json`（45）——都是高频登记文件，「常见冲突」说法合理；具体冲突历史无法从单仓 clone 验证 |
| 新开关 → env-registry（按名排序、flag 带 default） | ✅ 177 变量有序；56 个 feature-flag 全有 default；本次 5 个相关键都在且 documented |
| 新测试 → p5TestFiles + update-p5-manifest | ✅ 脚本存在且 `--check` 通过（436 files / 3539 cases）；但 case 锚与 skip 的冲突见 I-01 |
| 新文件 → fiveLayers additions + layer-review | ✅ 本次新文件（relationExtract/proactiveShadow×2/verifier/agentTasks×3/agentTaskBudget）都在 [fiveLayers.mjs](C:/Users/Administrator/Desktop/Today-H5-Prototype/server/tomorrow/archtest/fiveLayers.mjs):112-137 additions 与 [layer-review.json](C:/Users/Administrator/Desktop/Today-H5-Prototype/server/tomorrow/archtest/layer-review.json):1424-1543 中 |
| 新模型作业 → kernel/jobs.js + MODEL_CALLERS | ✅ `task.run`/`verify.check`/`proactive.shadow`/`memory.maintain` 均登记；[kernel.test.mjs](C:/Users/Administrator/Desktop/Today-H5-Prototype/server/tomorrow/archtest/kernel.test.mjs):22-36 MODEL_CALLERS 覆盖 executor/proactiveShadow/verifier |
| 新 JSON 域 → 注销清除 + 导出 | 部分：relations/agent-tasks/verifier/shadow 已清（admin/ownerPurge）；agent-task-budget 未登记；verifier/shadow 未导出（I-06） |
| 新 API → middleware SCOPED_APIS | ✅ [middleware.js](C:/Users/Administrator/Desktop/Today-H5-Prototype/middleware.js):39-41 含 relations、agent-tasks |
| `public/tomorrow.html` 卡死 13634 行 | ✅ 文件 13634 个换行（`split('\n')`=13635）；新前端逻辑在独立 [tomorrow-agent-tasks.js](C:/Users/Administrator/Desktop/Today-H5-Prototype/public/tomorrow-agent-tasks.js)；html 只多 1 个 script 标签（:3575） |
| 提交前 `rm -f data/loop-heartbeats.json` | ✅ 该文件被 `.gitignore:26 data/` 覆盖、未跟踪；运行时不提交 |
| 本地端到端命令 | ✅ `PORT`（[server.js](C:/Users/Administrator/Desktop/Today-H5-Prototype/server.js):16 默认 3701）、`P5_SESSION_SECRET`、`TOMORROW_DEMO_SESSION=1`、`POST /api/tomorrow/session`、`x-p5-session` 头都能对上（[session/route.js](C:/Users/Administrator/Desktop/Today-H5-Prototype/app/api/tomorrow/session/route.js):8-14；[ownerRead.js](C:/Users/Administrator/Desktop/Today-H5-Prototype/server/tomorrow/ownerRead.js):9）；未实际起服务（只读） |
| Playwright 截图 | ✗ 见 I-10 |

---

## 7. 实测证据（本机，只读命令）

| 命令 | 结果 |
|---|---|
| `git log -1` / `git status --porcelain` | `d7b5a6e`（三份文档提交）；工作区干净 |
| `node --test server/tomorrow/archtest/*.test.mjs` | **tests 20 / pass 20 / fail 0 / skipped 0** ✅ |
| `node server/tomorrow/archtest/fiveLayers.mjs --target` | `原范围补图 20；完整运行时 31`，exit 0 ✅ |
| `node scripts/p5-isolation-check.mjs` | `{"p5Status":1,"unchanged":true,...}`，exit 0（p5 自身失败被忽略） |
| `node scripts/run-p5.cjs`（= `npm run test:p5`） | `# tests 3540 / # pass 3539 / # fail 0 / # skipped 1`；`p5 incomplete/failed/skipped cases`；**exit 1** ❌ |
| `node scripts/tck-scenarios.mjs`（规则兜底） | `合计：6 包 / 15 张卡 / 0 个问题`，基线校验 ✓，exit 0 ✅；`REAL_MODEL_ENABLED=1` 真模型基线 **13 卡** 0 问题（差额=「模糊半句」allowEmpty 按设计 0 卡，见脚本双基线校验） |
| `node evals/memory/recall-offline.mjs` | `{"cases":119,"allTurnsRecalled":103,"caseRecall":0.866}` ✅（文档 103/119） |
| 干草堆闸门复现 | `haystackPlan(1500)` → `mentionsPerson` 放行 **76/1500 = 5.07%** ✅（文档 76 句/5%） |
| 1 跳检索复现 | 4 条 query 全 PASS（withGraph 分别召回 a/b/c/e），基线全 0/4 ✅（文档 4/4 vs 0/4） |
| `data/memory-bench/x13-r1.json` / `x13-r2.json` | R1 **97/100**、R2 **19/19**（分类型：single 28/30、update 20/20、temporal 19/20、multi 20/20、abstain 10/10；R2 update 12/12、multi 4/4、abstain 3/3）✅ |
| `app/api/tomorrow/export/route.test.mjs` | 5/5 通过（含「关系图谱进导出」）✅ |
| `node -e` 校验 env-registry | 177 vars、排序 OK、56 flags 均有 default ✅ |
| `git branch -r` / `git tag -l 'archive/*'` | gpt/muse 远端 19 个（19/19 已 merged）；archive 标签 0 |
| 线上数据目录只读盘点 | `C:\todaycap\view-data` 33 文件；`agent-tasks.json` 29046B、`relations.json` 4134B、`agent-task-budget.json` 350B；verifier/shadow 日志不存在（开关关） |
| 部署只读日志 | sync-demo 06:07-06:13 注入/PASS **9 键**（pid=12072）；watchdog 06:31/06:39/07:39 注入/PASS **8 键**（末次 pid=49656）；当前 3803 pid=13368 启动于 07:42 |
| `.env.local` 键存在性 | 主仓：8/9（缺 `TOMORROW_AGENT_TASKS`）；demo：有 `TOMORROW_AGENT_TASKS=1`；有 `DASHSCOPE_API_KEY`（只判存在） |
| `public/tomorrow.html` | 13634 个换行；`tomorrow-agent-tasks.js` 脚本标签 1 处 |
| `node scripts/dev/one-test.cjs …` | 无 `--full` 时无输出；`--full` 时 kernel-scheduler **7/7** |

---

## 8. 未覆盖 / 无法复现的范围（明确写出，避免误判）

1. **真模型测评数字**未复跑（需 DeepSeek key/额度、且会真实花钱）：run-task-agent-eval（12/12×2）、run-delegate-eval（28/28）、run-verifier-eval（12/12）、run-proactive-eval（18/18 vs 5/9）、run-relation-eval（38/38）、run-extract-eval（108/108）、R1/R2 重跑。本轮只核对了脚本存在性、用例数/分母、历史产物与文档互证。
2. **B0 115/119** 无法复现：gloss 缓存不在仓库（[gloss-cache.mjs](C:/Users/Administrator/Desktop/Today-H5-Prototype/evals/memory/gloss-cache.mjs) 需真模型生成）；103/119 已复现。
3. **过时+关系合并 9/9** 无可复跑用例（I-11）。
4. **Playwright 截图**未做（仓库未装 playwright；未起服务，遵守只读）。
5. **合并冲突历史**无法从当前 clone 验证（只验证了三个文件是高频登记文件）。
6. **部署业务未触碰**：未重启 3803、未跑 `runtime-switches -Check`、未改 `.env.local`/`.env.local`（部署侧）；I-03 的「未确认生效」需 DSH 按部署单实测。

---

## 附录 A：三份文档的定位（本次核对对象）

| 文档 | 关键节 | 本次核对结论 |
|---|---|---|
| HANDOFF-DSH-FULL-20261208.md（68 行） | §1 已完成清单、§2 开关顺序、§3 DSH 待办、§5 已知限制、§6 规则、§7 补漏 | 主体一致；§1 门禁口径（I-01）、§3 缺 #11 提醒；§2 执行前提需补 9 键确认（I-03） |
| DEV-PLAYBOOK-cc-20261208.md（106 行） | §1 方法、§2 写码套路、§3 坑表、§4 脚本、§5 CC 工具、§6 协作、§7 旧分支经验 | 方法论/坑表/套路与代码一致（含 URL 归一化、charset、纯函数、runJob、登记清单）；§4 one-test 输出（I-09）、Playwright（I-10）；§6「18 分支」数量（I-08） |
| ENGINEERING-LIST-20261208.md（96 行） | A/B/C 三表、复盘、B0 归因、交叉验证 | A/B 表状态与代码一致；B3/B4/复盘数字过期（I-02）；B3 范围含未做项（I-05）；C0 未出表、C1–C5/B1/B2 未开工（与文档一致） |

## 附录 B：本次核对用到的关键文件索引

- 开关/部署：[env-registry.json](C:/Users/Administrator/Desktop/Today-H5-Prototype/docs/env-registry.json)、[runtime-switches.json](C:/Users/Administrator/Desktop/Today-H5-Prototype/scripts/ops/runtime-switches.json)、[runtime-switches-defaults.test.mjs](C:/Users/Administrator/Desktop/Today-H5-Prototype/scripts/ops/runtime-switches-defaults.test.mjs)、[runtime-switches.ps1](C:/Users/Administrator/Desktop/Today-H5-Prototype/scripts/ops/runtime-switches.ps1)
- 能力代码：[scheduler.js](C:/Users/Administrator/Desktop/Today-H5-Prototype/server/tomorrow/kernel/scheduler.js)、[jobs.js](C:/Users/Administrator/Desktop/Today-H5-Prototype/server/tomorrow/kernel/jobs.js)、[roleModel.js](C:/Users/Administrator/Desktop/Today-H5-Prototype/server/tomorrow/judge/roleModel.js)、[agentTasks.js](C:/Users/Administrator/Desktop/Today-H5-Prototype/server/tomorrow/application/agentTasks.js)、[agentTaskBudget.js](C:/Users/Administrator/Desktop/Today-H5-Prototype/server/tomorrow/budget/agentTaskBudget.js)、[proactiveShadow.js](C:/Users/Administrator/Desktop/Today-H5-Prototype/server/tomorrow/application/proactiveShadow.js)、[verifier.js](C:/Users/Administrator/Desktop/Today-H5-Prototype/server/tomorrow/readModels/verifier.js)、[relationExtract.js](C:/Users/Administrator/Desktop/Today-H5-Prototype/server/tomorrow/memory/relationExtract.js)、[retrieve.js](C:/Users/Administrator/Desktop/Today-H5-Prototype/server/tomorrow/memory/retrieve.js)、[admission.js](C:/Users/Administrator/Desktop/Today-H5-Prototype/server/tomorrow/chat/admission.js)、[context.js](C:/Users/Administrator/Desktop/Today-H5-Prototype/server/tomorrow/chat/context.js)
- 数据权利：[export/route.js](C:/Users/Administrator/Desktop/Today-H5-Prototype/app/api/tomorrow/export/route.js)、[ownerPurge.js](C:/Users/Administrator/Desktop/Today-H5-Prototype/server/tomorrow/application/ownerPurge.js)、[admin.js](C:/Users/Administrator/Desktop/Today-H5-Prototype/server/tomorrow/application/admin.js)
- 测评：[evals/agents/](C:/Users/Administrator/Desktop/Today-H5-Prototype/evals/agents)、[evals/memory/recall-offline.mjs](C:/Users/Administrator/Desktop/Today-H5-Prototype/evals/memory/recall-offline.mjs)、[evals/memory/embed-cache.mjs](C:/Users/Administrator/Desktop/Today-H5-Prototype/evals/memory/embed-cache.mjs)、[gloss-cache.mjs](C:/Users/Administrator/Desktop/Today-H5-Prototype/evals/memory/gloss-cache.mjs)
- 门禁：[run-p5.cjs](C:/Users/Administrator/Desktop/Today-H5-Prototype/scripts/run-p5.cjs)、[p5-manifest.json](C:/Users/Administrator/Desktop/Today-H5-Prototype/scripts/p5-manifest.json)、[p5-isolation-check.mjs](C:/Users/Administrator/Desktop/Today-H5-Prototype/scripts/p5-isolation-check.mjs)、[tck-scenarios.mjs](C:/Users/Administrator/Desktop/Today-H5-Prototype/scripts/tck-scenarios.mjs)、[fiveLayers.mjs](C:/Users/Administrator/Desktop/Today-H5-Prototype/server/tomorrow/archtest/fiveLayers.mjs)
- 工具：[one-test.cjs](C:/Users/Administrator/Desktop/Today-H5-Prototype/scripts/dev/one-test.cjs)、[fix-layer-evidence.mjs](C:/Users/Administrator/Desktop/Today-H5-Prototype/scripts/dev/fix-layer-evidence.mjs)
