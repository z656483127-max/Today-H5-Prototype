# Tomorrow 工程交接说明书（cc → DSH，2026-12-11）

从今天起项目由 DSH 全权负责。本文是入口：先读第 1、2、3 节就能上线；第 4 节查每个机制；第 6 节是没做完的事。
基线：master（本文提交时全量测试 4239 项；沙盒缺 mammoth / pdfjs 的 8 例在你的机器上应为绿）。

---

## 1. 一页看懂底座（九层）
| 层 | 是什么 | 关键位置 |
|---|---|---|
| ⓪ 存储 | 旧 JSON 文件 + 主库 `app.sqlite`（StorePort，迁移在 `server/data/migrations/`）+ 新库 `tomorrow.sqlite`（消息 / 用量 / 后台任务已可迁入） | `server/store/`、`server/tomorrow/storage/`（`tomorrowDb.js` 开库与表结构、`collection.js` 整份集合通用件、`parity.js` 双写对账） |
| ① 执行回路 | 聊天轮 / 计划执行 / 后台任务三种「运行」，统一事件名、运行账本有父子与会话分组；聊天可断线续传 | `chat/reply.js`、`runtime/plan/`、`agentTasks/`、`runtime/runEvents.js`（事件名表）、`runtime/runLedger.js`、`runBuffer.js` |
| ② 调度心跳 | 唯一节拍器（G1）驱动全部定时回路；心跳台账 + 停摆 / 连败告警 + 夜间补跑 | `loopScheduler.cjs`、`loopHeartbeat.js`、`loopWatch.cjs` |
| ③ 上下文 | 200k 窗口整段装、记忆三档注入、超长头 60% / 尾 40% 截断、规则前情摘要 | `chat/turn.js`、`chat/context.js`、`memory/inject.js`、`textTruncate.js` |
| ④ 记忆 | 抽取 / 直写 / 过时对账 / 合并 / 新鲜度 / 最近变了 / 任务联动 / 主题与目标 / 完整变更记录 / 夜间反思与日记 | `memory.js`、`memory/*`、`chat/admission.js`、`nightlyRunner.js` |
| ⑤ 能力层 | 统一能力注册与调用入口（开关 / 参数 / 确认 / 日配额 / 超时 / 记账）；日期与算式工具；连接器框架；模型降级链 | `runtime/registry.js`、`runtime/catalog.js`、`lib/calc.js`、`capabilities/connector/`、`lib/llm.js` |
| ⑥ 投递管道 | 事件契约 v2、准入三路、重要度延迟记账、9 态执行结果、投递台账、sourceRuns（G3） | `events/contract.js`、`admissionState.js`、`deliveryOutcome.js`、`deliveryRelay.js` |
| ⑦ 观测评测 | 运行账本 + 管理台运行追踪；12 维度自评尺子；守卫层 100 例；跨会话记忆评测 | `scripts/eval/`（`bench12.mjs`、`run.mjs`、`memory-xsession.mjs`）、`evals/memory/` |
| ⑧ 治理 | 95 个功能开关带 stage / owner / reviewBy + 过期门禁 + 按账号白名单灰度（G4）；受管开关清单 | `docs/env-registry.json`、`contracts/flagRollout.js`、`scripts/ops/runtime-switches.json` |

**五层架构门禁**：`server/tomorrow/archtest/`。新文件必须在 `fiveLayers.mjs` 归层、在 `layer-review.json` 写职责与证据行；路由（L5）只能 import L4 门面。

---

## 2. 这周上线：建议开关
原则：**生产只开「已真机验证过」的；其余内测先开、生产先关。** 全部开关的定义与默认值以 `docs/env-registry.json` 为准。

| 开关 | 内测 | 生产 | 理由 |
|---|---|---|---|
| `TOMORROW_STORE_MESSAGES` / `_USAGE` / `_AGENT_TASKS` | dual | **dual** | 双写期间 JSON 一直是完整真相，随时可退；真机已验证 0 差异。不要直接切 sqlite |
| `TOMORROW_CHAT_DETACH`（断线续传） | 1 | 1（单实例部署时） | 服务端已真机验证；多实例时续看必须回到同一进程（缓冲在内存），否则先关 |
| `TOMORROW_CALC_TOOLS`（日期 / 算式） | 1 | 1 | 真机 5 题全对，只在像要算时追加工具 |
| `TOMORROW_MEMORY_CHANGES` / `_TASK_LINK` | 1 | 1 | 真机验证过；误判可在记忆页「还是旧的对」撤回 |
| `TOMORROW_MEMORY_TOPICS`（维护时补归类） | 1 | 先关 | 抽取时归类已上线不受它管；补归类会多一点模型调用 |
| `TOMORROW_PLAN_V1`（计划执行） | 1 | 先关 | 回放稳定后再开 |
| G1 节拍器相关、G2 `TOMORROW_CONNECTORS_V1` / `TOMORROW_MODEL_FALLBACK`、G3 全部 | 1 | 先关 | 刚合入，未做真机验证 |
| 天级调阈 `TOMORROW_THRESHOLD_TUNE` | 影子 | 关 | 先看影子结果再生效 |

---

## 3. 上线步骤（照着做）
1. **体检**：`STORE_DATA_DIR=<数据目录> node scripts/ops/launch-preflight.mjs`（带上要开的开关环境变量）。红项必须处理，黄项看一眼。
2. **备份**：整个数据目录（含 `app.sqlite*`、`tomorrow.sqlite*`、所有 `*.json`）。
3. **导入**（开 dual 之前，停服做）：
   ```bash
   node scripts/ops/migrate-messages-sqlite.mjs
   ```
   ```bash
   node scripts/ops/migrate-usage-sqlite.mjs
   ```
   ```bash
   node scripts/ops/migrate-agent-tasks-sqlite.mjs
   ```
4. **再体检一次**，确认三域「JSON 条数 = SQLite 条数」。
5. **按第 2 节设开关，启动**。主库新迁移（048–051）启动时自动应用。
6. **观察**：登录后看 `/api/health?detail=1`——`loops`（回路都在跑）、`alerts`（停摆 / 连败告警）、`storeParity`（各域 `mismatches` 应为 0）。日志搜 `[store-parity]` 和 `[loop-watch]`。
7. **回退**：
   - 存储：把 `TOMORROW_STORE_*` 改回 `json` 重启即可（dual 期间 JSON 完整）。若出现差异，停服后对应脚本加 `--resync`（以 JSON 为准覆盖库）。
   - 其他功能：对应开关改回默认重启。

---

## 4. 各机制速查（位置 / 开关 / 怎么验 / 怎么退）
| 机制 | 位置 | 开关 | 怎么验 | 回退 |
|---|---|---|---|---|
| 断线续传 | `runBuffer.js`、`app/api/chat/runs/[runId]/events`、`/cancel`、前端 `sseConsume` | `TOMORROW_CHAT_DETACH` | 发一句长回复，中途断网再恢复，回复完整不重复；「停止」仍有效 | 关开关 |
| 存储三档 | `messageStore.js`、`usageLedger.js`、`agentTasks/store.js` | `TOMORROW_STORE_*`、`TOMORROW_SQLITE_PATH` | 体检脚本 + `storeParity` | 改回 json |
| 对账计数 | `storage/parity.js` | — | `/api/health?detail=1` 的 `storeParity` | — |
| 事件名表 | `runtime/runEvents.js` | — | `run-events.test.mjs`：代码发的事件必须登记 | 新事件先登记再发 |
| 运行账本树 | `runtime/runLedger.js`（parentId / groupId） | `TOMORROW_RUNTIME_V1` | 管理台运行追踪 | — |
| 日期 / 算式 | `lib/calc.js`、`lib/tools.js` CALC_TOOLS | `TOMORROW_CALC_TOOLS` | 「下下周五几号」「三人分摊」 | 关开关 |
| 计划执行小补 | `runtime/plan/execute.js`（无事可做 / 退避 / idempotent） | `TOMORROW_PLAN_V1` | `plan.test.mjs` | 关开关 |
| 记忆最近变了 | `memory/recentChanges.js` | `TOMORROW_MEMORY_CHANGES` | 说「跳槽了」后新对话 | 关开关 |
| 任务联动 | `memory/taskLink.js`、`application/tasks.js` | `TOMORROW_MEMORY_TASK_LINK` | 任务完成后计划进「已过时」 | 关开关 / 记忆页撤回 |
| 主题 / 目标 | `lib/memory-themes.js`、`memory/goal.js`、`memory/topics.js` | `TOMORROW_MEMORY_TOPICS`（只管补归类） | 记忆页主题筛选、「你一直在追的」 | 关开关 |
| 变更记录 | `memory.changeLog`、`/api/tomorrow/memory/changelog` | — | 记忆页底部「变更记录」 | — |
| 回路看门 | `loopWatch.cjs`（告警落盘 + webhook） | `LOOP_ALERT_WEBHOOK` | health 的 `alerts` | — |

---

## 5. 测试与合并规矩
- 全量：`npm run test:p5`。新测试要登记进 `package.json` 的 `p5TestFiles`，再 `node scripts/update-p5-manifest.cjs <用例总数>`。
- 改了登记过的文件后跑 `node scripts/dev/fix-layer-evidence.mjs` 修证据行号。
- 新环境变量必须登记 `docs/env-registry.json`（功能开关要带 stage / owner / since / reviewBy）。
- 新存储文件必须进数据地图 `server/tomorrow/data-map.test.mjs` 并在 `application/ownerPurge.js` 写清除。
- 主库迁移下一个编号 **052**。`tomorrow.sqlite` 的表结构在 `storage/tomorrowDb.js` 的 SCHEMA 里按版本号追加（当前到 3）。
- **推送前**：全局搜 `<<<<<<<` / `>>>>>>>` + 跑全量。登记类文件（env-registry、layer-review、fiveLayers、p5TestFiles、迁移盘点）一律按名字合并、两边都保留。
- 真机验证用 `scripts/dev/runtime-replay.cjs`（密码走 `XV_PASS`，不进仓库）和 `scripts/eval/memory-xsession.mjs`。

---

## 6. 没做完的（建议顺序）
1. **记忆迁 SQLite**：方案已写好并获批，`docs/plan/E0第2批-记忆迁SQLite-方案-20261211.md`（读写点已盘点：18 个写入口 + 夜间整理自写文件 + 5 处直读）。约半天到一天。可直接复用 `storage/collection.js`。
2. **统一验收**：`scripts/eval/bench12.mjs` 只测了 6/12 维，补主动克制 / 速度 / 隐私等，前后对比出总分。
3. **存储切纯 sqlite**：三域 dual 稳定一周、体检绿后，逐域切 sqlite（先 `--resync`）。
4. **后台任务独立工作区**：每次运行一个临时目录，结束清理（对齐 Today task-agent-runs）。
5. **提示词集中管理**：提示词散在各文件字符串里，无版本、不和评测挂钩。
6. 小项：「它替你办成的事」进【关于我自己】；记忆读写权限矩阵（出现第二个写入方时再做）；连接器接第一家外部服务（需要开发者账号）；滚动摘要（实测窗口用不满，等需要再做）。

## 7. 已知坑
- `.gitignore` 的 `data/` 曾把 `server/data/migrations` 一起忽略，已放行；新 SQL 正常 `git add` 即可。
- Windows 上测试里取路径要用 `fileURLToPath`，别用 `URL.pathname`。
- Linux 上 unref 的定时器会让测试提前结束（表现为「Promise still pending」），测试里加一个普通定时器保活。
- 断线续传的运行缓冲在进程内存里：多实例、进程重启都会丢续看能力（回复本身照常落库）。
- dual 模式下如果有人绕过存储接口直接改 JSON 文件，会出现对账差异——所有读写都要走存储接口。

## 8. 文档索引
- 底座方案与复筛：`docs/plan/底层架构全量对标Today-方案-20261211.md`、`底层架构-遗漏项交叉验证-20261211.md`、`基座补全总图-20261211.md`
- 工程规划与推进日志：`docs/plan/cc-工程规划-底层架构对标-20261211.md`、`cc-夜间自动推进-流程与日志-20261211.md`
- 记忆：`docs/plan/记忆架构成熟度-对照Today-20261211.md`、`E0第2批-记忆迁SQLite-方案-20261211.md`
- 交接与开关：`docs/plan/DSH-工程交接-20261211.md`（§8–§10 开关建议）、`DSH-任务卡-底层架构对标-20261211.md`
- 开源对照研究：`docs/research/oss-20261211/distill-runtime-plan.md`
