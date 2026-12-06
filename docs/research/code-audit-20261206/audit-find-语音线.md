# audit-find-语音线 —— 交叉验证遗留待核项（P1-5 报告未覆盖的 5 个问题逐条核实）

- 时间：2026-12-06 18:55–19:10Z（北京 2026-12-07 02:55–03:10）
- 执行：agent-62（lead 指派深查）
- 输入：`xv-round-语音线.md`；主仓 `Today-H5-Prototype`（HEAD 9f82646，工作树干净，`.env.local` 被 .gitignore:6 忽略=无提交记录）；部署 `D:\chatgpt today验证路径\demo-acceptance\.env.local`；watchdog `D:\todaycap\beta-watch\watch3803.ps1` + `restart-env.resolved.json` + `env-3803.full.json`（Dec 3 PEB 快照）+ 运行日志 `logs\server-3803.20261206-103201.out.log`；`target/P1-5-语音B2B3修复报告-20261207.md`
- 方法：只读读代码/读配置/读日志/读 PEB 快照 + 公网带 cookie 探针实测。未改任何文件。

## 总判定

**xv-round-语音线.md 一句话结论里的 5 个"报告未覆盖问题"全部核实成立**，其中 2 项证据升级（F2/F5-秘钥），1 项数字口径需修正（"7 键=1"实为 6 键=1 + 1 键=20）。

---

## F1 主仓 .env.local 与附C 开关表冲突 —— 成立（数字口径修正）

| 开关 | 附C 内测期值（docs/plan/TCK-DEPLOY-CHECKLIST-20261207.md L284–292） | 主仓 .env.local 现值（mtime 2026-12-06 09:43:38） | 冲突 |
| --- | --- | --- | --- |
| TCK_CARD | 1（灰度起点） | 1 | 无（但 demo 未落地，见 F3） |
| TCK_PREGEN | 1 | 1 | 无 |
| QA_CARD_V2 | 1（第 3 步） | 1 | 无 |
| TCK_DAILY_LIMIT | **12** | **20** | ✗ 冲突 |
| MANAGE_BYPASS | **0（保持关）** | **1** | ✗ 冲突（附C C.2：=1 隐式拉起三块轮询） |
| ROUTINES_TICK | **0（保持关）** | **1** | ✗ 冲突 |
| TASK_REAPER_TICK | **0（保持关）** | **1** | ✗ 冲突 |
| LABEL_PRODUCER_ENABLED | 1（第 4 步） | 无行 | 无（主仓未设） |
| TOMORROW_EXTRACT_MODEL | 1（保持开） | 无行（demo 侧=1） | 无 |

- 数字口径修正：复核原文一句话写"**7 键=1**"；逐行读取为 **6 键=1**（TCK_CARD/PREGEN/QA_CARD_V2/MANAGE_BYPASS/ROUTINES_TICK/TASK_REAPER_TICK）+ **1 键=20**（TCK_DAILY_LIMIT）。
- 附C L278 的 demo 现况声明（仅 EXTRACT_MODEL=1，其余 8 项无行）与 demo `.env.local` 实读一致 ✓。
- 主仓 `.env.local` 被 .gitignore 第 6 行忽略，git status 干净 → "无提交记录"属实（mtime 09:43:38 为无痕修改）✓。

## F2 NODE_ENV production→development（上轮已修又坏）—— 成立

- 上轮记录：`xv-final-部署线.md` ⑥ 记录 9:41 运行时 `NODE_ENV=production`（PID 9976，05:48 启动），并写"较上轮 development 已修"✓（上轮"已修"属实）。
- 现状：`watch3803.ps1` **L118** `'NODE_ENV' = 'development'`（lead-hardcoded）；`restart-env.resolved.json`：`NODE_ENV=development source=lead-hardcoded`；当前 3803（PID 22944，10:32:04 由 watchdog spawn）→ **又回 development** ✓。
- dev 模式副作用实据：当前进程 out.log 出现 `[scheduler] started (interval 60s)`（development 下 instrumentation 直开，见 F3），`.next` 目录 10:32–10:35 被重建（xv-round-语音线 F4 引证成立）。
- P1-5 报告对 watchdog 的 NODE_ENV 口径未披露 ✓（grep 报告仅提及 10:15 事故实例的 production，未提 watchdog 硬编码 development）。

## F3 SCHEDULER_ENABLED 未注入→调度器默认开（"env 关、运行时开"同类新例）—— 成立

- 代码：主仓根 `instrumentation.js` **L3**：`if (process.env.NEXT_RUNTIME === 'nodejs' && process.env.SCHEDULER_ENABLED !== '0')` → 未注入即开 ✓。
- 对比：Dec 3 PEB 快照（env-3803.full.json，capturedAt 2026-12-03T01:45:08-0800，sourcePid 9492）`SCHEDULER_ENABLED=0`（显式关）；今日 `restart-env.resolved.json` 无该键（watchdog 三源：demo .env.local 无行、主仓 4 键不含它、LeadOverrides 不含它）✓。
- 运行时实证（当前进程 out.log）：
  - `"scheduling":{"schedulerEnabled":true,...}`（release 行）
  - `[scheduler] started (interval 60s)`
  - `> 推送守护：每 300s tick（GUARDIAN_TOKEN 已配)`；日志中连续 `POST /api/tomorrow/push/tick 200` 与 `/api/tomorrow/proactive/tick 200`。
- 附带实证（F3 原文"TCK 灰度未落地"）：带 beta05 会话探针 `GET /api/tomorrow/tck/today` → **404**（tck 关态）✓。

## F4 P5_SESSION_SECRET 已变更且未披露 —— 成立

- Dec 3 PEB 快照：`P5_SESSION_SECRET=369dabfc7e028154`。
- 今日：demo `.env.local` = `062198faeb75d43c`（与主仓 `.env.local` 同值 062198fa…；restart-env.resolved.json `source=demo-env.local`，len 16）→ **已轮换** ✓。
- P1-5 报告全文 grep：无 P5_SESSION_SECRET 提及 → **未披露** ✓。
- 变更窗口证据：demo `.env.local` mtime 2026-12-06 10:31:01（本次 B3 修复窗口）、主仓 `.env.local` mtime 09:43:38；两文件均无 git 记录（部署端非 git 仓、主仓被 ignore）→ 谁/何时改仅能靠 mtime 定位，与复核原文"待核"口径一致。

## F5 start-all.ps1 无 authn 活雷未拆 —— 成立

- 代码实读 `D:\todaycap\start-all.ps1`：L33–45 只读 demo `.env.local` 注入；L47–50 仅补 `NODE_ENV=production / PORT=3803 / TZ / NODE_OPTIONS`；**不注入 TOMORROW_AUTHN_ENABLED / AUTHN_DB / STORE_DATA_DIR / GUARDIAN_TOKEN** ✓。
- demo `.env.local` 实读：无 AUTHN_ENABLED/AUTHN_DB/STORE_DATA_DIR/GUARDIAN_TOKEN（仅 AUTHN_ORIGIN + AUTHN_SESSION_CHECK_BASE）→ 经 start-all 重启 = authn 全关 + STORE_DATA_DIR 回落 demo/data ✓。
- 历史实证：P1-5 报告自述 10:15 事故（PID 39196，无 authn env、Origin=死域名、登录 404 authn.disabled）与"start-all.ps1 的启动形态一致"——活雷已真实触发过一次 ✓。

---

## 问题清单（只列证据，不给建议）

| # | 问题 | 证据 |
| --- | --- | --- |
| V-1 | 主仓 .env.local 三个"保持 0"开关被置 1 + TCK_DAILY_LIMIT=20（违反附C C.1/C.2）；复核原文"7 键=1"数字不精确（实为 6 键=1 + 1 键=20） | 主仓 .env.local 逐行 vs 附C L284–292 |
| V-2 | watchdog 硬编码 NODE_ENV=development，生产口径在 production→development 间反复（上轮修、本轮又坏），P1-5 未披露 | watch3803.ps1 L118；xv-final-部署线 ⑥；restart-env.resolved.json |
| V-3 | SCHEDULER_ENABLED 三链（demo .env.local/watchdog/main）均未注入 → 默认开：运行时 schedulerEnabled:true + 60s scheduler + 300s 推送守护；Dec 3 快照为显式 0，属静默漂移 | instrumentation.js L3；Dec3 PEB vs 现 PEB；out.log 三行 |
| V-4 | P5_SESSION_SECRET 369dabfc→062198fa 已轮换且未在改动清单披露；会话失效根因可能含轮换而非仅"重启" | Dec3 PEB；demo/main .env.local；P1-5 报告 grep 零提及 |
| V-5 | start-all.ps1 仍是"无 authn 启动"活雷（已真实触发过 10:15 事故），GUARDIAN_TOKEN 仍为 fixture-guardian-secret（watch3803.ps1 L110 沿用） | start-all.ps1 L33–50；demo .env.local；P1-5 报告事故自述 |

## 本轮未覆盖（明确写出）

- 3803/桥进程的 PEB 未重 dump（沿用 xv-round-语音线 PID 22944 dump + 我方 restart-env.resolved.json/out.log 实读）；F6（ooxml 导入错误）与 F7（证据缺口）不在本任务 5 项内，未复核；F3 中"附C 计划值 vs demo 全关"仅做了 tck/today 单接口探针（asks/feed/batches 沿用上轮已验 404 结论）；火山侧授权恢复无法本机验证（沿用上轮判定）。
