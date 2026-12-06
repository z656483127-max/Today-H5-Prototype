# full-audit-③④ —— 测试盲区 / 部署运维单点（全审查 · 只读）

- 日期：2026-12-06/07（本机 UTC-8，报告内时间以北京 +08 标注处为准）
- 基线：主仓 `C:\Users\Administrator\Desktop\Today-H5-Prototype`，`master` @ `f05c430`（工作树干净）；cc 分支 `origin/claude/serene-dijkstra-vb1n9x` @ `648bc3e`（未合入）；部署目录 `D:\chatgpt today验证路径\demo-acceptance`（**非 git 仓**）；在线 3803 = PID 42364；watchdog = PID 16276。
- 只读声明：全程只读文件 / git 只读命令 / `node scripts/run-p5.cjs --check` / 单文件 `node --test` / `schtasks /query` / `GET /api/health` / 只读解析备份 zip。**未写仓库、未改 demo/3803、未重启任何进程、未跑全量（避免抢 cc 资源）**。唯一写入 = 本报告。
- 本轮证据来源：仓库源码与 git 历史、`C:\todaycap\beta-watch\*`（watch.log / alerts.log / restarts.jsonl / logs/、restart-env.resolved.json、env-3803.masked.json）、`C:\todaycap\backups\*.zip`、`C:\todaycap\logs\backup.log`、计划任务、demo 运行日志、上一轮审计 `C:\todaycap\audit-test-system.md` 与 `docs/research/code-audit-20261206/audit-find-语音线.md`（仅作交叉印证）。

## 结论

1. **③ 测试线：门禁骨架明显进步，但覆盖仍"绿而不实"。** `p5-manifest + SHA-256 内容冻结 + 精确用例数 + 0 skip/todo` 已把"删测试/改断言/跳测试"拦在门外（本轮 `--check`：384 文件 / 3202 用例通过）。盲区集中在四类：**前端交互零浏览器自动化**（384 个测试全是 node:test，无 playwright/jsdom）；**cc 的对话压缩/记忆生命周期只在未合分支**，master 门禁对它零覆盖；**长尾意图 90 句是"只打印不退出"的脚本**，不是门禁；**env-registry 门禁挡不住动态键**（已实测漏 2 个）。
2. **④ 部署运维线存在 P0：运维配置没有唯一源，任何一次重启都会让生产降级/换库。** 当前 3803 的 release banner 显示 7 个功能开关全 true（另有 TCK_PREGEN 等），但三条重启路径（`start-all.ps1` / `sync-demo.ps1` / `watch3803.ps1`）分别只带 22 / 22+4+12 / 31 个键，均不含 QA/TCK/PUSH/VAPID/大部分 flags；`start-all` 重启还会关掉 authn、把数据目录切到 `demo\data`（该目录在 12-06 10:22–10:27 确实被写过，已发生）。叠加 watchdog 无自启/只写本地日志、PUSH 密钥只在主仓 `.env.local`、GUARDIAN_TOKEN 是脚本里硬编码的弱值、备份是"活文件直接复制/无校验/无恢复演练"，**当前部署不可安全重启、不可安全恢复**。
3. 严格按本轮问题计：🔴P0 × 2 项（配置源分裂 / 重启即失 authn+换库）、🟠P1 × 8 项、🟡P2 × 9 项、⚪P3 × 3 项。未发现"全绿是伪造"的证据；门禁本身是可信的，问题在覆盖范围与运维路径。

---

## ③ 测试盲区

### ③-问题清单

| ID | 严重度 | 位置 | 现象与证据 | 影响 |
|---|---|---|---|---|
| T-1 | 🟠P1 | cc 分支 `0eaefee`、`3192b65`、`648bc3e`（未合 master） | **对话压缩（M1）、记忆生命周期/构建任务化（M2/M4/M6）只存在于 cc 分支**：`0eaefee` 新增 `server/tomorrow/chat/digest.js` + `chat-digest.test.mjs`，`3192b65` 改 `memory/tier.js` + 新增 `memory-today-parity.test.mjs`，两处同时改 `package.json`/`scripts/p5-manifest.json`。master 的 3202 用例**不含**这两个文件；master 在 merge-base（`7ba6538`）后又进了 2 个提交（`c335caf`、`f05c430`），合并时 manifest/package.json 必然冲突。 | 现在全量"全绿"不覆盖 cc 新功能；合并当天门禁要重新对账，冲突处理不好就会把新测试漏在门外。 |
| T-2 | 🟠P1 | 分支文件 `server/tomorrow/chat/digest.js`、`chat-digest.test.mjs` | 对话压缩测试虽有纯函数 + 15 轮链路两类，但**上限未测穿**：`DIGEST_SOURCE_LIMIT=50`（同步 messageStore 单页上限），链路用例只造 14 轮（28 条消息）；>50 条更早消息会**静默不摘要**，无测试。另：只压 user 轮、assistant 轮全丢（"你刚才说"类指代无测试）；未测 `/api/chat`/SSE 端到端、未测并发轮、未测前端展示。 | "压缩"上线后长会话仍会丢最早上下文，且无回归能发现。 |
| T-3 | 🟠P1 | 分支 `server/tomorrow/memory-today-parity.test.mjs`（末条 test）、`docs/plan/AUTOMATION-20261206.md` | 分支内最后一个测试 **"现状锁定：同主题混入不同确定度时，夜间整轮拒跑（已知问题，待拍板后改契约）"**，直接断言 `runNightlyReflection(...).code === 'nightly.unsafe_plan'` —— 把已知 bug 冻结成期望；注释写明"待拍板"。同时 M3（记忆写入可见）、L1（回路心跳台账）、J1/J2（判断映射/confidence）在自动化表中仍是未做项。 | 错误行为被测试保护，拍板拖延就永久化；记忆"生命周期"只落了一半。 |
| T-4 | 🟠P1 | `package.json`（无 devDependencies）、384 个 `*.test.mjs`、`server/tomorrow/mem-badge-viz-unified.test.mjs:15-38`、`server/tck/qa-card-static.test.mjs:39-45`、`server/tck/today-tck.test.mjs` | **前端/宿主交互零浏览器自动化**：仓库无 playwright/jsdom 依赖，测试全是 node:test；23 个测试读 `public/*.html`、22 个用 vm+手写 DOM stub。具体：记忆红点 4 条断言**全是源码 regex**（`assert.match(html, /refreshMemTabBadge.../)`），`refreshMemTabBadge` 的取数/paint 从未被执行；QA 卡点击/翻页/提交/SSE 桥只测到纯函数（`buildReadableText/pageCount/canSubmit`）+ 钩子出现次数；任务页按钮（完成/延后/折叠）、今天卡动作、TCK 宿主 `public/tck/host.mjs` 挂载渲染均无真实 DOM/事件/网络测试（宿主只在 `gate-bypass` 单测 `elementGuard`、在 `page-csp` 清单里被静态点名；任务单自述"真浏览器交叉验证"是手工）。 | 前端回归只能靠人工真机；红点/按钮类 bug 可以全绿上线。 |
| T-5 | 🟡P2 | `evals/intent/composer-longtail.mjs`、`composer-replay.mjs`、`composer-residual.mjs`、`composer-holdout.mjs`、`evals/planner/rule-entry.mjs`、`package.json p5TestFiles` | 意图路由新规则的**长尾回归不是门禁**：90 句长尾脚本只 `console.log` PASS/FAIL/漏判清单，文件里没有 `process.exitCode`；不在 `p5TestFiles`（`p5-integrity` 只强制 `evals/*.test.mjs` 顶层、不含 `evals/intent/*`）。意图单测 `intentRouter.test.mjs`（约 27 句）+ 分支内待合并集才是门禁。 | 已知错判（口令/口语/完成陈述）不会被 CI 拦截，只在有人手动跑脚本时可见。 |
| T-6 | 🟡P2 | `scripts/p5-integrity.cjs`（单行实现）、`scripts/run-p5.cjs:4-6`、`.githooks/pre-commit:1-4`、无 `.github/`、`docs/handover docs/test-verification.md:3-9`、`docs/flaky-observation-agent13-p2.md:8-11` | 冻结机制强但仍有四道绕道面：① 未登记测试只强制 `server/tomorrow/**/*.test.mjs` + `evals/*.test.mjs` 两个 glob，其他目录（`server/tck`、`lib`、`server/p5`、`evals/intent` 子目录）新增测试漏登记**不报错**（当前 384=384 无缺口，机制缺口在）；② manifest 刷新靠同一 agent 手工 `update-p5-manifest.cjs N`，文档自述"Git/CI 无法阻止 reviewer 批准错误基线、branch protection 属仓库管理"；③ **无 CI**（`.github/` 不存在，`docs/ci/verify-workflow.yml` 只是模板），本地 hook 可 `git commit --no-verify` 绕过；④ 套件带条件 skip（`security-hardening.test.mjs:106` registerHooks、`memorySearch.test.mjs` FTS5、`owner-slots.test.mjs:42` Windows-only、symlink EPERM），而 runner 要求 `skipped==0`，故**套件实际上只能在 Windows/Node24 全绿**，Linux/CI 上会直接红。 | 冻结防的是"改"，防不了"漏"与"本地绕过"；跨平台/CI 化被自己的 skip 卡死。 |
| T-7 | 🟡P2 | `C:\todaycap\xv-p5-full-run.txt`（09:37，`# tests 3070 / pass 3070 / duration 67.7s`）、`scripts/p5-manifest.json` mtime 14:38、`复盘/CURRENT-STATE.md`（2807/2807） | 全量绿证据时点不齐：最后留痕的完整运行是 **3070/3070**；之后 manifest 已到 **3202**（+132），本轮 `--check` 只验清单完整性不跑用例；14:41/14:42 两个提交若 pre-commit 生效（hook 已配置、时长约 70s 与提交间隔吻合）应已跑过，但**无日志留痕**。CURRENT-STATE 仍写旧口径 2807。 | 对外报"当前全量绿"缺少可复核证据；数字口径混用。 |
| T-8 | 🟡P2 | `lib/rateLimit.js:1-5`、`server/tomorrow/plannerGateway.test.mjs`、`server/tomorrow/taskWorker-attempts.test.mjs`、`scripts/p5-integrity.cjs environment()`、`docs/flaky-observation-agent13-p2.md` | 可靠性残留：① 2 个测试用真实定时器（`sleep(600/2400)`、heartbeat 40ms），高负载下易抖；② 181/384 文件改写 `process.env`，靠 node:test 每文件独立进程兜底（同文件内顺序依赖靠人）；③ flaky 文档自述多 agent 并行跑全量会因临时目录/env/端口冲突；④ **`TZ` 不在测试环境白名单**（`environment()` 只保留 PATH/SystemRoot/.../CI），测试随本机 OS 时区跑，而部署 `TZ=Asia/Shanghai`；任务单明确列出的 6 处"本地日"残留恰好测试测不出（测试绿 ≠ 部署时区行为正确）。 | 偶发红会诱导误判/重跑；时区类 bug 永远漏网。 |
| T-9 | ⚪P3 | `.githooks/pre-commit` | pre-commit 每次 commit 跑全量（当前 ~68s）+ archtest；提交频率高（12-06 14:04–14:42 六个提交）时易催生 `--no-verify`，而 CI 缺位 → 一旦绕过就没有第二道门。 | 门禁使用习惯风险（非缺陷）。 |

### ③ 反证 / 已修复（避免误判）

- `p5-manifest` 冻结真实存在：`p5-integrity.cjs` 对每个测试文件做**规范化 LF 的 SHA-256**，`run-p5.cjs` 要求 `pass==cases && skipped==0 && todo==0`，实测 `--check` 输出 `p5 inventory verified: 384 files / 3202 cases`（exit 0）。
- 上轮审计（`C:\todaycap\audit-test-system.md`）点名的"7 个测试文件未进全量"已修复：现在磁盘 384 = 登记 384，`snapshot()` 还会拒绝 `server/tomorrow/**`、`evals/*` 未登记新测试。
- 部署环境隔离已修：`environment()` 会剥离 `TOMORROW_*/STORE_*/P5_*/DEEPSEEK_*...` 并固定 AUTHN=0 等，上轮"父进程 AUTHN=1 导致 217 fail"的污染面大幅收窄。
- 仍有行为级测试的功能：`task-salience-ui.test.mjs:111-183` 用 vm 真跑 `renderTasks` 断言四组顺序/成员/折叠；`qa-card-static.test.mjs:47-86` 真跑 QA 卡纯逻辑并与服务端 `answerTextOf` 逐字对齐；`intentRouter.test.mjs:131-170` 真跑 `prepareReply` 断言工具开关；`gate-bypass.test.mjs` 单测 `elementGuard` 三道闸；`ds-p1-backup-restore.test.mjs` 18 用例覆盖仓库 Node 备份/恢复脚本。
- `env-registry.test.mjs` 本身 5/5 绿（含陈旧项/结构/动态 `TCK_SOURCE_` 族）。

### ③ env-registry 门禁的实测盲点（与 ④ 配置漂移相连）

- 门禁正则只认 `process.env.X`、`env.X`、`env['X']`（`server/tomorrow/env-registry.test.mjs:20-27`）；**动态键 `env[flag]` 不认**。实测：`server/tomorrow/judge/voiceCapability.js:8,21` 用 `env[flag]` 读 `TOMORROW_ASR_ENABLED`/`TOMORROW_TTS_ENABLED`，这两个变量**在 registry(144 条) 里没有、在 `.env.local` 里却真实设置**，门禁仍绿。
- 扫描范围只含 `server/lib/app` + 5 个根文件；`scripts/voice-bridge/server.mjs`（`VOICE_MAIN_API`、`VOICE_BRIDGE_PORT`、`TOMORROW_PUBLIC_ORIGIN`）、Dockerfile/compose 的 `HOST`、`TOMORROW_DEMO_ALLOW_REMOTE`、`TOMORROW_GUARDIANS_ENABLED`、`TOMORROW_DIST_DIR` 等 9 个"只在 example/部署脚本出现"的键全部不登记、不校验。
- 结论：**"新增开关必须登记"的门禁有洞**，④ 里 `voiceCapability`/语音桥/容器变量已经漏在门外。

---

## ④ 部署运维单点

### ④-问题清单

| ID | 严重度 | 位置 | 现象与证据 | 影响 |
|---|---|---|---|---|
| D-1 | 🔴P0 | `scripts/ops/start-all.ps1:34-57`、`scripts/ops/sync-demo.ps1:41-66,107-147`、`D:\chatgpt today验证路径\demo-acceptance\.env.local`（22 键）、`server/store/sqlite.js:9` | **重启即失 authn / 换数据目录。** `start-all`/`sync-demo` 只加载 demo `.env.local`（22 键，无 `TOMORROW_AUTHN_ENABLED`、无 `STORE_DATA_DIR`、无 PUSH/GUARDIAN/QA/TCK/MANAGE）再强制 `NODE_ENV=production/PORT=3803/TZ`。缺 `STORE_DATA_DIR` 时 `sqlite.js:9` 回退 `cwd/data` → `demo\data`（旧库 618MB级别不对，实为 618,496B @12-03；`demo\data\app.sqlite-wal`、messages/memory 在 12-06 10:22–10:27 被真实写入）；缺 AUTHN 则 authn 关闭。上一轮审计已记录该路径真实触发 10:15 事故（`docs/research/code-audit-20261206/audit-find-语音线.md:72`："start-all.ps1 仍是'无 authn 启动'活雷（已真实触发过 10:15 事故）"）。 | 机器重启（`Tomorrow-StartAll` 计划任务）→ 公网/局域网 3803 **无登录态**、连到另一套旧数据；用户看到"数据全丢/别人会话"。P0。 |
| D-2 | 🟠P1 | `D:\chatgpt today验证路径\demo-acceptance\view-out.log` 首行、`C:\todaycap\beta-watch\logs\server-3803.*.out.log` 首行 | **当前生产配置只存在于"某个父 shell 环境里"，仓库/脚本无法复现。** 当前进程（PID 42364，14:10 启动）release banner：`CHAT_RULE_CLARIFICATIONS/LONG_TASK_CONTEXT/NATIVE_STREAM/FEED_BATCHES/CARD_SCHEMA_V2/MANAGE_BYPASS` 全 true、`feedBatchesCursorSecret:true`、`manageRecoveryPolling:true`；启动日志另有 `TCK_PREGEN` 已启用。而 watchdog 在 02:28/02:32/04:03（+08）拉起的进程 banner 是**同名 flags 全 false**（`beta-watch\logs\server-3803.20261206-*.out.log`），`envKeyCount` 30/31。全仓 grep `TOMORROW_CHAT_NATIVE_STREAM=1` 等只命中报告/证据文件，**无启动脚本设置这些值**；`FEED_BATCHES_CURSOR_SECRET` 在运行态为 true 但任何 env 文件都没有。 | 现在"能用"是人工环境的结果；重启/换人/换机即失去全部灰度功能，且没有任何文件记录"线上应该开哪些开关"。 |
| D-3 | 🟠P1 | `scripts/ops/sync-demo.ps1:107-147`、`C:\todaycap\beta-watch\logs\*.err.log`、`alerts.log`、`restarts.jsonl` | **部署流程本身制造"真崩溃"，watchdog 再把部署当故障拉起。** `sync-demo -Full` 先同步源码 → npm install → `next build`（**在运行中的服务正在读的 `.next` 上原地重建**）→ 再 `Stop-Process` 杀死 3803 → 重启。构建窗口内运行进程会读到半成品 `.next`：err 日志出现 `ENOENT .next/routes-manifest.json`、`MODULE_NOT_FOUND .next/server/app/api/...`；watchdog 在 12-07 02:28、02:32、04:03（+08）三次判定"进程不存在"并 spawn（`restarts.jsonl`，1 小时内 3 次，已贴近 `RestartBudgetPerHour=3`）。 | 每次发版都可能触发崩溃+自动拉起+与部署脚本互踩；生产高峰发版=用户会话中断。 |
| D-4 | 🟠P1 | `C:\todaycap\beta-watch\watch3803.ps1`（全文件）、`schtasks`、`scripts/ops/start-all.ps1:100-111` | **watchdog 没有守护者，告警只落本地。** 计划任务只有 `Tomorrow-StartAll`（登录时）、`Tomorrow-Backup`（每日 04:00），**没有 watchdog 自启项**；`start-all` 只起 3803/8091/cpolar/tick，不启动 watchdog；watchdog 进程 12-06 10:27 起为手工常驻。`Write-Alert` 只追加 `alerts.log`（无外部通知）；"health 连续 3 次失败但进程仍在"只告警不拉起（设计如此，但事件循环卡死/半死时无人处理）；恢复判定是**单次 health 200**（日志可见 spawn 后 4s 宣告 RECOVERY，随后 `/api/health` 又 500、`authn/session` 500 数十秒）；重启预算 3/h 用尽后只告警。 | 机器重启/会话注销后 watchdog 消失，3803 挂掉无人拉起；本地日志没人看；"恢复成功"可能误报。 |
| D-5 | 🟠P1 | 主仓 `.env.local`、demo `.env.local`、`watch3803.ps1:107-129`、`routines-tick.ps1:4`、`middleware.js:71-85`、`pushService.js:1-13,252-267`、`app/api/tomorrow/push/vapid/route.js:11` | **密钥现状（逐项）**：① `PUSH_VAPID_PRIVATE/PUBLIC` 只在主仓 `.env.local`（43/87 字符）；demo `.env.local` 与 watchdog resolved env **都没有** → 任何 `start-all/sync-demo/watchdog` 重启后 `pushService.configured()=false`，`/api/tomorrow/push/vapid` 503、到点推送失效（fail-closed，不假成功）。② `GUARDIAN_TOKEN`：主仓 64 字符**无人使用**；运行/watchdog 用**脚本硬编码** `fixture-guardian-secret`（23 字节，`watch3803.ps1:110`、`routines-tick.ps1:4`、测试 fixture 同值）；该弱值经父 shell 进入生产，且 4 个内部端点（`manage/recover`、`push/tick`、`nightly/rebuild`、`nightly/run`）靠它 fail-closed 保护（`middleware.js:71-85`），cpolar 公网可达。③ `P5_SESSION_SECRET`：主仓与 demo **同值同哈希**、长度 16 字符，低于 `.env.example` 注释建议的 `openssl rand -hex 16`（32 字符）；Dockerfile 未注入时随机生成（重启全部会话失效）。④ `TOMORROW_EXTRACT_MODEL`：主仓=1、demo=1，watchdog 经 demo 继承=1，**正常**。⑤ **明文凭据入库**：`scripts/ops/HANDOVER.md:15`（beta01~05 / Tomorrow2026、admin/admin-2026）、`scripts/ops/pw-halfsteady.mjs:18`、`start-all.ps1:130`、`docs/muse/*.md` 均含内测账号密码，且都在 git 跟踪/已推 origin 的历史里。 | 推送/夜间重建在重启后静默失效；弱 guardian token + 公网 = 内部端点可被爆破；密码入 git 历史需按泄露处置。 |
| D-6 | 🟠P1 | `server/tomorrow/chat/turn.js:7,21,42,52`、`server/store/sqlite.js:9,21,24-28`、`server/tomorrow/fileLock.js`、`server-3803.js:103-152,173,195,219,246`、`lib/rateLimit.js:1-5`、`railway.json:7-8` | **单实例假设清单（扩实例会坏）**：① `activeTurns` 是进程内 `Set`，同会话并发轮判重只在单进程有效（任务单自述"⑤ activeTurns 仅进程内——扩多实例时再改"，`docs/plan/DSH-TASKS-20261206.md:82`）；② SQLite 是 `globalThis` 单例 + WAL/busy_timeout(3000)，同卷多进程尚可，跨容器/跨卷无方案（`railway.json` 明确 `numReplicas:1`，Docker volume 每副本独立）；③ 几十个 JSON 域靠 `.lock`（O_EXCL+原子写）互斥，只在同一文件系统可靠；④ **每个实例都会跑同一批定时器**：guardian tick 5min、nightly、brief、TCK pregen、routines、reaper（`server-3803.js` 六处 `setInterval`），多实例=重复推送/重复夜间重建；push 去重预占存本地 JSON，跨实例不去重；⑤ 内存态限流（`lib/rateLimit.js`、"单进程内存滑动窗口"）、loginLimiter、plannerGateway 缓存；⑥ SSE/WS 连接绑定单实例（`server-3803.js` upgrade），多实例需粘性会话；语音桥固定 `127.0.0.1:8091` 每实例一份。 | 扩实例前必须先迁共享存储 + 分布式锁/leader 选举 + 跨实例去重，无现成开关；当前架构 = 单机单进程。 |
| D-7 | 🟠P1 | `scripts/ops/backup.ps1:50-61`（与 `C:\todaycap\backup.ps1` 同哈希）、计划任务 `Tomorrow-Backup`、`C:\todaycap\backups\*.zip`、`C:\todaycap\logs\backup.log` | **备份每日有，但一致性/可恢复性没保证。** 计划任务每日 04:00、Last Result=0、12-03~12-06 共 4 份 zip（含 view-data/view-authn/demo env/voice env）。但：① 备份是**服务运行时直接 Copy-Item**，无停写、无 SQLite 在线备份 API（如 `VACUUM INTO`/backup API）、无 `integrity_check`；② 脚本注释称"跳过 sqlite wal/shm"，实际判断是 `EndsWith('.wal')`，与真实后缀 `app.sqlite-wal`（`-wal`）**不匹配** → 12-06 zip 里实际含 `app.sqlite-wal` 4,144,752B + shm（已解包核验），DB 与 WAL 复制时点不一致有损坏风险；③ `backup.log` 只有 4 条"备份完成"，**没有任何恢复记录**，HANDOVER "备份可恢复（跑过一次）"无日志/文件佐证；恢复脚本（`:24-39`）直接覆盖在线目录、无 pre-restore 快照、无校验、只"提示"停服；④ zip 里 `env\demo.env.local` 是旧版 1,489B（当前 2,118B），恢复会把配置回滚到旧版；⑤ 备份明文含全部密钥+用户记忆，无加密、无异地（同 C 盘）；⑥ 不覆盖 `demo\data`、`demo\.data`（一旦误启动换库，新写入不在备份范围）。 | RPO=24h；恢复一次可能回滚配置/损坏 DB，且恢复后启动又落入 D-1 的配置漂移。 |
| D-8 | 🟡P2 | `watch3803.ps1:114`、`middleware.js:70-85`、`.env.local`/demo env、HANDOVER/D12 | **环境/域名耦合与文档漂移**：`TOMORROW_AUTHN_ORIGIN` 被写死为 `https://34f35e6e.r16.cpolar.top`（demo env 与 watchdog override 同值），而 HANDOVER 记录的旧公网域是 `31529052.r3.cpolar.cn`、watchdog 注释自述旧域 `5a9f3ee7` 已"404 死亡" → **cpolar 免费隧道域名会变，每次换域要同步改 env+watchdog+文档，漏一处登录/CSRF 即挂**。`D12` 称"配置唯一源 = demo `.env.local`"，但 demo env 只有 22 键、不足以启动生产（D-1 反例）。 | 换隧道=高风险人工操作；文档与实际不一致会误导接手人。 |
| D-9 | 🟡P2 | `server-3803.js` 启动 `logRelease`、`.env.example` `TOMORROW_BUILD_SHA=`、`git log origin/master..master`、demo 非 git | **发布不可追溯**：在线版本 banner `version:"unknown"`（未设 `TOMORROW_BUILD_SHA`，`.env.example` 也为空）；本地 master 有 2 个提交（`c335caf`/`f05c430`）**未推 origin**；demo-acceptance 不是 git 仓、靠目录复制部署，无法回答"线上是哪个 commit"。 | 线上问题无法定位到提交；磁盘故障会丢 2 个未推提交。 |
| D-10 | 🟡P2 | `Dockerfile`、`docker-compose.yml`、`railway.json`、`.env.example`（46 键）vs `docs/env-registry.json`（144 条） | **容器/Railway 配置与实际部署脱节且不完整**：Dockerfile 设 `PORT=3000`、`HOST=0.0.0.0`（但代码读 `BIND_HOST`，`HOST` 无人读 → 无效配置）、硬编码 `TOMORROW_DEMO_SESSION=1`/`TOMORROW_DEMO_ALLOW_REMOTE=1`、同一容器起语音桥、`P5_SESSION_SECRET` 空则随机；compose 只映射 `127.0.0.1:3000:3000`；railway `numReplicas:1`。实际部署是 Windows + `D:\node.exe` + 3803 + cpolar，容器链未作为生产路径。`.env.example` 46 键 vs registry 144 条：**107 个登记变量未出现在 example**（含 4 个 secret：`OPERATOR_KEY/P5_SESSION_SECRET/PUSH_VAPID_PRIVATE/TOMORROW_AUTHN_PROXY_KEY` 与 26 个 feature flag），若照 example 部署会缺密钥/开关。 | 照文档部署 Railway/容器 = 缺配置；两套世界观并存，交接易踩。 |
| D-11 | 🟡P2 | `railway.json`、cpolar、`watch3803.ps1` 日志 | **基础设施单点**：单台 Windows 主机 + 单个 Node 进程 + cpolar 免费隧道 + 单块 C 盘；watchdog/备份/数据/代码全在同一机;隧道断=公网全断（HANDOVER 自述"cpolar 免费版会断"）。 | 单点故障=全站不可用；无高可用设计（内测可接受，但须知情）。 |
| D-12 | 🟡P2 | `C:\todaycap\logs\start-all.log`（未细读）、`sync-demo` 回归调用 | 启动/同步脚本对失败处理偏"继续"：`start-all` 各段失败只 Say 不退出（L5 `$ErrorActionPreference='Continue'`，段内无 exit 非 0）；`sync-demo` 回归失败只打印"❌ 回归有失败"并继续完成（L170），不 return 非 0。 | 自动化/人看到"完成"字样可能误判成功。 |
| D-13 | ⚪P3 | `docs/env-registry.json`、`.env.example` | 文档口径不全：registry 144 条中 46 条写入 example、其余仅在 registry；example 另有 9 条未登记（`HOST`、`TOMORROW_PUBLIC_ORIGIN`、`TOMORROW_DEMO_ALLOW_REMOTE`、`TOMORROW_VOICE_BRIDGE_ENABLED`、`VOICE_BRIDGE_PORT`、`TOMORROW_GUARDIANS_ENABLED`、`TOMORROW_DIST_DIR`、`TOMORROW_ASR_ENABLED`、`TOMORROW_TTS_ENABLED`）；语音桥 env 契约无登记。 | 运维无法从单一文档知道完整必需项。 |

### ④ 配置漂移矩阵（逐开关抽样核对）

| 开关 | `.env.example` | 主仓 `.env.local` | demo `.env.local`（生产工作目录） | watchdog 重启 env | Dockerfile | 当前在线（日志实证） | 结论 |
|---|---|---|---|---|---|---|---|
| `PORT` | 3701 | 3000 | 3000 | 写死 3803 | 3000 | 3803 | 四处 4 个值 |
| `NODE_ENV` | 未列 | 未设 | 未设 | **development**（写死） | production | 生产构建 | watchdog 拉起=dev 模式 |
| `STORE_DATA_DIR` | `./data` | 未设 | 未设 | `C:\todaycap\view-data`（写死） | `/app/data` | 未知（父 shell） | 重启路径不一致→D-1 |
| `TOMORROW_AUTHN_ENABLED` | 0 | 1 | **未设** | 写死 1 | 未设 | 1（session 200/401） | start-all/sync-demo 重启丢失 |
| `TOMORROW_AUTHN_ORIGIN` | `127.0.0.1:3701` | cpolar 域名 | cpolar 域名 | cpolar 域名（写死） | 由 Railway 变量 | 运行中 | 换隧道需三处手改 |
| `MANAGE_BYPASS` | 0 | 0 | **未设** | **未设** | 未设 | **true** | 仅当前 shell |
| `FEED_BATCHES` / `CARD_SCHEMA_V2` | 0 | 未设 | 未设 | 未设 | 未设 | **true/false 对比见 D-2：当前 true** | 仅当前 shell |
| `TOMORROW_CHAT_*`（3 个） | 0 | 未设 | 未设 | 未设 | 未设 | **全 true** | 仅当前 shell |
| `QA_CARD_V2` | 0 | 1 | **未设** | 未设 | 未设 | 未公示（推断 1） | 重启丢失 |
| `TCK_CARD` / `TCK_PREGEN` | 0/0 | 1/1 | 未设 | 未设 | 未设 | `TCK_PREGEN` 启动日志已启用 | 重启丢失 |
| `ROUTINES_TICK`/`TASK_REAPER_TICK` | 0 | 0 | 未设 | 未设 | 未设 | 经 `MANAGE_BYPASS=1` 实际已启动 | 依赖 shell |
| `PUSH_VAPID_PRIVATE` | **未列** | set(43) | **未设** | 未设 | 未设 | 未知 | 重启后 push 503 |
| `GUARDIAN_TOKEN` | 空 | set(64，未用) | **未设** | 写死 `fixture-guardian-secret`(23) | 未设 | 23 字节弱值 | 双 token 并存 |
| `P5_SESSION_SECRET` | 注释示例 | set(16) | set(16，同值) | set(16) | 空则随机 | 16 | 强度/单点 |
| `TOMORROW_EXTRACT_MODEL` | 0 | 1 | 1 | 1（继承 demo） | 未设 | 推断 1 | 正常 |
| `FEED_BATCHES_CURSOR_SECRET` | 空 | 未设 | 未设 | 未设 | 未设 | **configured:true** | 运行态独有，来源不明 |

### ④ 单实例扩展问题清单（摘要）

1. 会话并发防重 `activeTurns`：`server/tomorrow/chat/turn.js:7`（进程内 Set）→ 多实例同会话可双开。
2. SQLite：`server/store/sqlite.js:9,21,24-28`（`globalThis` 单例、WAL、busy_timeout 3000）→ 单卷可多进程，多卷无方案；`railway.json:7-8` `numReplicas:1`。
3. 文件锁：`server/tomorrow/fileLock.js`（O_EXCL `.lock` + 原子写）→ 跨容器/网络盘不可靠；JSON 状态域（memory/messages/asks/push-subscriptions/briefJobs/...）全部依赖。
4. 定时器：`server-3803.js:103-152`（guardian 5min）、`:173`（brief）、`:195`（TCK pregen）、`:219`（routines）、`:246`（reaper）→ 每实例重复执行；无 leader 选举。
5. 推送幂等：`pushService.js`（pending 预占 JSON 本地卷）→ 多实例跨卷重复推送；跨卷订阅分裂。
6. 内存态限流/缓存：`lib/rateLimit.js:1-5`、`authn/loginLimiter`、`ports/plannerGateway` → 多实例限额×N。
7. SSE/WS：`server-3803.js` upgrade 直连本进程 → 负载均衡需粘性会话；语音桥每实例一份 `127.0.0.1:8091`。
8. 部署：单 Windows 主机 + 单 Node 进程 + cpolar 隧道 + 单 C 盘备份；watchdog 手工常驻。

### ④ watchdog 时序证据（12-07 +08）

- `alerts.log`：02:28:39/02:32:01/04:03:29 三次 `[RESTART-BEGIN] 真崩溃：server-3803.js 进程不存在（连续 2 轮），端口 3803 空闲 → 自动拉起`；每次 3–5s 后 `[RECOVERY] health 恢复`；`restarts.jsonl` 记录 spawn/recovery 6 条，`envKeyCount` 30→31（说明两次拉起之间 env 源变过）。
- `beta-watch\logs\server-3803.20261206-120329.err.log`：`MODULE_NOT_FOUND`（`.next/server/app/api/tomorrow/manage/recover/route.js` 等）与 `ENOENT .next/routes-manifest.json` → 与 `sync-demo` 原地 build 强相关（D-3）。
- 拉起的环境：`restart-env.resolved.json`（writtenAt 2026-12-07 04:03:29 +08）`sourceOf`：demo 15 键 + 主仓 4 键 + lead 写死 12 键 = 31 键；`requiredEnvKeys` 只有 14 个；`crossCheckAgainstLiveSnapshot` 已记录 `TOMORROW_AUTHN_ORIGIN` Resolved(31)≠Live(24) 差异。拉起日志 banner flags 全 false、`NODE_ENV=development`（起 dev 编译、有 `Compiling ...` 行）= 与生产实例（production `.next`）不同物种。

### ④ Railway / 容器核查（只读）

- `railway.json`：Dockerfile 构建、`healthcheckPath=/api/health`、`numReplicas:1`、`restartPolicyType=ON_FAILURE`。**未发现 Railway 部署/流量在跑的本地证据**；Railway 控制台变量无法从本机只读核查（列未知）。
- 现网实际入口：本地 3803 + `https://34f35e6e.r16.cpolar.top`（CURRENT-STATE/最近实测记录）；旧域 `31529052.r3.cpolar.cn`（HANDOVER）已过期。容器链与真实部署是两套体系。

---

## 未覆盖 / 未知（诚实边界）

1. **Railway 控制台变量与部署状态未知**（无访问权限/无 CLI 登录证据）；只能按文件审计。
2. **当前 3803 进程完整 env 无法直接读取**（未做注入/内存读取，遵守只读）；D-2 的功能开关结论来自启动 stdout 的 `[tomorrow-release]` banner 与行为日志，不是进程 env 快照；`env-3803*.json` 是 12-03 旧快照（当时 flags 全 false、AUTHN_ORIGIN 还是 LAN）。
3. **未跑全量测试**（3070/3202）——只跑 `run-p5.cjs --check` 与 `env-registry.test.mjs`；避免与 cc 抢资源/写临时数据。
4. **cc 分支只做 `git show/diff` 只读审查**，未 checkout、未跑其 2 个新测试；`chat-digest/memory-today-parity` 的实际通过状态未验证。
5. **未实测备份恢复**（只读约束下会覆盖在线数据），恢复结论基于脚本文本 + zip 条目 + 日志；未验证 zip 内 SQLite 可打开/通过 `integrity_check`。
6. 未验证公网登录/真机交互；只做过 `GET http://127.0.0.1:3803/api/health`（`status:ok, backend:sqlite, tables:48, readOnly:true`）。
7. 未逐条复核"时区残留 6 处"代码（沿用任务单/前审计口径）；本轮只新增"测试 TZ 不受控"这一结构性结论。
8. 未覆盖角度 ①②⑤ 等（其他并行审计线）；本报告只回答③④。

## 建议处置顺序（只排序，未执行）

1. **P0 配置源收口**：为 3803 建立唯一、受版本管理的启动 env（含 flags/PUSH/GUARDIAN/AUTHN/STORE_DATA_DIR），`start-all`/`sync-demo`/watchdog 共用同一解析器；在收口前**禁止重启 3803**。
2. **P1 停机窗口发布**：`next build` 输出到新目录后原子切换（或先停服再 build），watchdog 在部署窗口进入 pause（STOP.flag 机制已有），避免把发版当崩溃。
3. **P1 密钥**：VAPID 进部署 env；guardian token 换成随机强值并只存 env（脚本不写死）；P5 secret 加长；清理 git 历史中的内测口令。
4. **P1 watchdog 自启 + 外告警 + 恢复二次确认**（≥2 次/10s 稳定）。
5. **P1 备份改造**：停写或 SQLite 在线备份、修复 `-wal` 后缀判断、加 `integrity_check`、恢复演练留痕、异地/加密。
6. **P2 测试补洞**：给 ⑤ 红点/QA 卡/任务页按钮/TCK 宿主补一个真实浏览器 smoke（可 Playwright 独立脚本，不塞 p5）；长尾脚本接退出码并登记；env-registry 支持动态键；cc 分支合并前先对 manifest 冲突出方案。
7. **P2 发布可追溯**：注入 `TOMORROW_BUILD_SHA`，推送未推提交，demo 部署留 commit 清单。

---

## 附：关键证据索引

- 测试门禁：`scripts/p5-integrity.cjs`、`scripts/run-p5.cjs:4-6`、`scripts/p5-manifest.json`（384/3202）、`.githooks/pre-commit`、`docs/test-verification.md:3-9`、`docs/flaky-observation-agent13-p2.md:8-11`、`C:\todaycap\xv-p5-full-run.txt`（3070/3070）。
- 覆盖缺口：`server/tomorrow/mem-badge-viz-unified.test.mjs:15-38`、`server/tck/qa-card-static.test.mjs:39-45`、`server/tck/today-tck.test.mjs`、`evals/intent/composer-longtail.mjs`、`package.json p5TestFiles`。
- env 门禁：`server/tomorrow/env-registry.test.mjs:20-27`、`server/tomorrow/judge/voiceCapability.js:8,21`、`docs/env-registry.json`（144）、`.env.example`（46）。
- cc 分支：`0eaefee`（M1 对话压缩）、`3192b65`（M2/M4/M6 + memory-today-parity）、`648bc3e`（"现状锁定"已知 bug）；merge-base `7ba6538`；`docs/plan/AUTOMATION-20261206.md`（分支内，M3/L1/J1/J2 未做）。
- 运行/运维：`D:\chatgpt today验证路径\demo-acceptance\view-out.log`（首行 release banner）、`C:\todaycap\beta-watch\{watch.log,alerts.log,restarts.jsonl,status.json,restart-env.resolved.json}`、`beta-watch\logs\*.err.log`、`schtasks /query /v`（Tomorrow-StartAll/Backup）、`GET /api/health`。
- 配置源脚本：`scripts/ops/start-all.ps1:34-57`、`scripts/ops/sync-demo.ps1:41-66,107-147`、`watch3803.ps1:107-129,331-382,449-465,662-665`、`routines-tick.ps1:4`、`Dockerfile`、`docker-compose.yml`、`railway.json:7-8`。
- 备份：`scripts/ops/backup.ps1:24-77`（含 `.wal` 后缀 bug）、`C:\todaycap\backups\tomorrow-backup-20261206-040002.zip` 条目、`C:\todaycap\logs\backup.log`。
- 单实例：`server/tomorrow/chat/turn.js:7`、`server/store/sqlite.js:9,21,24-28`、`server/tomorrow/fileLock.js`、`server-3803.js:103-152,173,195,219,246`、`lib/rateLimit.js:1-5`、`docs/plan/DSH-TASKS-20261206.md:82`。
- 交叉印证（非本轮实测）：`C:\todaycap\audit-test-system.md`、`docs/research/code-audit-20261206/audit-find-语音线.md:72`。
