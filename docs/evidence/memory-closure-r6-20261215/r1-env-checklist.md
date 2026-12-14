# 第六轮 P1-2 · 内测开测 env 显式化 / 回滚开关 / 规则契约清单（2026-12-15）

范围：只读核对生产 3803 与启动脚本；**未修改** `C:\todaycap\inject-switches.ps1`、`start-3803.ps1`、`view-data`、`view-authn`。需 lead/运维落地的注入项见 §8。
配套证据：`r1-env-3803-peb-readonly.json`（只读 PEB 抓取，无密钥）、`r6-new-account-smoke.json`（新账号 smoke 行为验证）。

## 1. 结论（TL;DR）

1. **`TOMORROW_CHAT_TASK_RULE` 当前未显式注入**：启动脚本（`inject-switches.ps1` / `start-3803.ps1` / `start-all.ps1`）都没有它；生产 3803 进程真实 env（只读 PEB）也 **缺失** 该键。现在靠代码缺省 `env.TOMORROW_CHAT_TASK_RULE !== '0'`（= 未设即开）兜底 → **必须显式写 `TOMORROW_CHAT_TASK_RULE=1`**。
2. **回滚口径要精确写 `0`**：`taskRuleEnabled()` 是 `!== '0'`，设成 `false` / 空串 / `off` 都仍然算开；只有精确 `0` 才会回退模型路径。
3. **三开关现状**：`TOMORROW_MEMORY_AUTO_COMMIT=1`（inject-switches）、`TOMORROW_EXTRACT_AUTO_APPLY=1`（inject-switches）、`TOMORROW_SIDE_MEMORY=1`（**只在 `start-3803.ps1`，不在 inject-switches**）——3803 实测三者均 `1`。
4. `TOMORROW_CHAT_TOOL_LOOP=1`、`TOMORROW_CHAT_LOOP_MAX_MS=120000`、`TOMORROW_QUALITY_V1=1`、`TOMORROW_CHAT_RATE_MAX=20`、`TOMORROW_CHAT_DAILY_TOKEN_BUDGET=5000000` 均已在 3803 生效（实测/B 预算档）。
5. 其它启动器差异：`start-all.ps1` **没有** `TOMORROW_SIDE_MEMORY` / `TOMORROW_QUALITY_V1` / `TOMORROW_CHAT_TASK_RULE`；`scripts/ops/runtime-switches.json` 只有 `MEMORY_AUTO_COMMIT/QUALITY_V1/CHAT_TOOL_LOOP`（无 SIDE_MEMORY/TASK_RULE/EXTRACT_AUTO_APPLY）。**内测请统一以 `start-3803.ps1` 为准，并把缺的键并进 `inject-switches.ps1`**。

## 2. 只读核对方式与快照

- **生产进程只读 env（不写生产、不落盘密钥）**：仓库自带 `scripts/ops/read-process-env.py`（Windows PEB `OpenProcess(QUERY|VM_READ)+ReadProcessMemory`，只打印 `--keys` 给的键，不注入/不挂起/不改目标）。
  ```powershell
  # 先只读找 3803 listener 的 PID（不杀/不重启）
  $pid3803 = (Get-NetTCPConnection -LocalPort 3803 -State Listen).OwningProcess | Select-Object -First 1
  & python scripts/ops/read-process-env.py --pid $pid3803 --keys TOMORROW_CHAT_TASK_RULE,TOMORROW_MEMORY_AUTO_COMMIT,TOMORROW_SIDE_MEMORY,TOMORROW_EXTRACT_AUTO_APPLY,TOMORROW_CHAT_TOOL_LOOP,TOMORROW_CHAT_LOOP_MAX_MS,TOMORROW_QUALITY_V1,TOMORROW_CHAT_RATE_MAX,TOMORROW_CHAT_DAILY_TOKEN_BUDGET,REAL_MODEL_ENABLED,TOMORROW_AUTHN_ENABLED,STORE_DATA_DIR,TOMORROW_AUTHN_DB
  ```
- **本次抓取**：`docs/evidence/memory-closure-r6-20261215/r1-env-3803-peb-readonly.json`。抓取时 3803 listener = **PID 19132**（10:33:59 起；约 10:50 抓取）。输出摘要：`ok=true, envKeyCount=182, missing=["TOMORROW_CHAT_TASK_RULE"]`，其余关键键见 §3 表。更早 10:27 对 PID 11188 的只读抓取结果同值（三开关=1、TASK_RULE 缺失）。（注意：3803 在 10:33 左右被外部重启为 PID 19132；不是本任务操作。）
- **健康只读**：`GET http://127.0.0.1:3803/api/health`（只读；返回 `status:ok, backend:sqlite, db:ok`）。**不要**对 3803 做任何 POST/PATCH/DELETE/登录/chat，也不要对 3803 跑 smoke 脚本（`R6_BASE` 指向 3803 会被脚本的安全护栏拒绝）。
- **启动脚本只读快照**：`C:\todaycap\inject-switches.ps1`（mtime 2026-12-14 07:34:39，SHA-256 `51FCF52660C377842739FD438FDAF5B5FC67C980AFEA7B6B68C4AEB32053384F`；未改）。`start-3803.ps1` 先建全套 env → 逐行 `Invoke-Expression` inject-switches → 再强制 `TOMORROW_QUALITY_V1=1`、`RATE_MAX=20`、`BUDGET=5000000`、`PORT`。

> 说明：`.env.local` 里虽有 `TOMORROW_CHAT_TOOL_LOOP` 等，但 `start-3803.ps1` 只挑了少数键（DEEPSEEK/DASHSCOPE/GUARDIAN_TOKEN/CONNECTOR_TOKEN_SECRET/AUTHN_ORIGIN）；真正决定 3803 的是 `Set-ProdEnv` + `inject-switches.ps1` 的实测 env（上表）。`server-3803.js` 启动时 `@next/env` 只补未设置项，不覆盖已注入 env。

## 3. 内测开测 env 清单（当前值 = 3803 真实 env；建议值 = 开测目标；回滚值 = 出事即改并重启）

### A. 规则 / 质量 / 模型回路（开测 Gate 核心）

| env | 作用 | 当前（3803 实测） | 建议值 | 回滚值 / 说明 |
|---|---|---|---|---|
| `TOMORROW_CHAT_TASK_RULE` | 显式待办句确定性建任务（`ak7-task-explicit` + `deterministicTaskEligible` + `workMeta.turnId`）；缺失/非 `'0'` 都算开 | **缺失**（代码缺省开） | **`1`（显式注入）** | **`0`（精确）** → 回退模型 `task_create` 路径；回执 guard 仍生效（§4） |
| `TOMORROW_CHAT_TOOL_LOOP` | 聊天工具回填多轮循环（模型工具链 task_create/event_create/generate_document 等） | `1` | `1` | `0` → 不跑多轮工具；压力句/文档会失去模型工具路径 |
| `TOMORROW_CHAT_LOOP_MAX_MS` | 工具循环总时限 | `120000` | `120000`（保留） | 按需；太小会截断模型链 |
| `TOMORROW_QUALITY_V1` | 聊天收尾质检 + 明显未做成时模型重写一次（失败回退 reply.js 版本） | `1` | `1` | `0` → 关闭质检/重写（回退原 reply.js） |
| `REAL_MODEL_ENABLED` | 真实模型总闸（合 `.env.local` key） | `1` | `1` | `0` → mock/规则路径（内测不可用） |
| `TOMORROW_CHAT_RATE_MAX` | 每账号每分钟聊天轮数上限 | `20` | `20`（内测档） | 调大需评估成本；`0`=不限（仅 E2E/副本） |
| `TOMORROW_CHAT_DAILY_TOKEN_BUDGET` | 每账号每业务日 token 预算 | `5000000` | `5000000` | 调大需成本审批；`0`=不限（仅副本） |
| `TOMORROW_BUILD_SHA` | 发布审计标识（health/release 日志/证据对照） | `unknown`（start-3803 写 `night-final` 但被 inject 前值? 实际为 unknown） | 建议部署时写最终 commit 短 sha | 非行为开关；建议 lead 收口 |

### B. 自动记忆三开关 + 记忆链（三开关齐开 = 内测默认）

| env | 作用 | 当前（3803 实测） | 建议值 | 回滚值 / 说明 |
|---|---|---|---|---|
| `TOMORROW_MEMORY_AUTO_COMMIT` | **开关1**：亲口陈述直写 facts + `memory.updated(via:auto)`；问句/寒暄/请求/推断/禁忌仍不走（gate） | `1`（inject-switches） | `1` | `0` → 全部进待确认队列（原行为） |
| `TOMORROW_SIDE_MEMORY` | **开关2**：侧聊（`conversationId !== 'main'`）里陈述写 `source=side:<conv>` 事实，主对话注入可见 | `1`（**仅 start-3803.ps1**） | `1`，并建议并入 inject-switches | `0` → 侧聊不写 side 事实 |
| `TOMORROW_EXTRACT_AUTO_APPLY` | **开关3**：`loopScheduler auto_memory_sweep` 每 30s 把 pending 候选直接落库（禁忌留待确认；问句/寒暄/请求 hold 不自动落；R2 TTL/上限只清 hold） | `1`（inject-switches） | `1` | `0` → 候选留在 extract-pending 等用户确认（原行为） |
| `TOMORROW_CANDIDATE_PIPELINE_ENABLED` | 候选管线（旧 experiment） | 未设/`0` | **保持未设/`0`** | ⚠ 设 `1` 会让 `autoCommitEnabled()` 变 false（与 AUTO_COMMIT 互斥） |
| `TOMORROW_EXTRACT_MODEL` | 抽取用模型（=1；否则规则模板） | `1` | `1` | `0` → 规则抽取（覆盖变差） |
| `TOMORROW_RELATION_EXTRACT` | 关系图谱模型/规则抽取总闸 | `1` | `1` | `0` → 停关系抽取（已有边保留） |
| `TOMORROW_MEMORY_MERGE` / `_CHANGES` / `_TASK_LINK` / `_TOPICS` | 记忆整理/最近变化/任务完成联动失效/主题归类 | `1/1/1/1` | 保留 `1` | 各自 `0` 回退对应子功能（无数据迁移） |
| `TOMORROW_MEMORY_CONCEPT` / `_CATALOG` / `_STRUCTURE` / `_CONFLICT` | 语义检索概念扩展 / 主题目录注入 / 结构化字段 / 冲突对账 | `1/1/1/1` | 保留 `1` | 各自 `0` 回退（只读侧/只增字段；`CONFLICT` 写侧注意） |
| `TOMORROW_MEMORY_STEWARD` / `_SUPERSEDE` / `_SUMMARY` / `_PROFILE_INLINE` / `_R4` / `_TOOLS` / `_DIARY` / `_FILES` / `_GLOSS` | 记忆管家/失效对账/画像/语义召回等默认开能力 | 未逐一实测（多为缺省 `1`） | 保留缺省 | 非本轮改动；缺省开，异常按 env-registry 逐项关 |
| `TOMORROW_SEMANTIC_RECALL` | 语义检索（W1；缺 DASHSCOPE key 自动 fail-open 回 FTS） | 未设（缺省 `1`） | 保留缺省 | `0` → 只走 FTS |

### C. 鉴权 / 数据路径 / 运行（开测前必须复核；**切勿指错**）

| env | 作用 | 当前（3803 实测） | 建议值 | 回滚值 / 说明 |
|---|---|---|---|---|
| `STORE_DATA_DIR` | 数据根（生产 `view-data`） | `C:\todaycap\view-data` | 不变 | 指错=写到别处/空数据；副本必须改 |
| `TOMORROW_SQLITE_PATH` | tomorrow 热库 | `C:/todaycap/view-data/tomorrow.sqlite` | 不变 | 与 STORE_DATA_DIR 配套 |
| `TOMORROW_AUTHN_DB` | authn 库 | `C:\todaycap\view-authn\authn.sqlite` | 不变 | 账号隔离根；副本用副本路径（smoke 脚本只允许 `*authn*.sqlite` 副本） |
| `TOMORROW_AUTHN_ENABLED` | 账号登录模式（cookie `tomorrow_session`；owner=ownerId） | `1` | `1` | `0` → 回 demo 单 owner（**内测绝不可关**，会失去多账号隔离） |
| `TOMORROW_AUTHN_ORIGIN` | 登录 CSRF/同源校验的配置 origin（隧道子域） | 当前 `https://60d7e078.r16.cpolar.top`（随隧道变；start-3803 从 `.env.local` 取） | 内测公网新域名（或 `auto`） | 换域需同步/改 auto；否则登录 403 |
| `TOMORROW_AUTHN_SESSION_CHECK_BASE` | 内部 session 校验 base | `http://127.0.0.1:3803` | 不变 | 副本改副本端口 |
| `TOMORROW_AUTHN_ALLOW_HTTP_LOOPBACK` | 允许回环 HTTP 会话 cookie（副本/本机） | `1` | `1`（本机/副本必需） | 0 时回环 HTTP cookie 不生效 |
| `TOMORROW_AUTHN_ALLOW_HTTP_LAN` | 临时放行 RFC1918 私网 HTTP（内测 beta 临时通道；正式应 HTTPS） | `1` | 内测按需；正式部署应改 HTTPS 并 `0` 收紧 | `0` → 仅 HTTPS/loopback（安全收紧项，非本轮） |
| `TOMORROW_PUBLIC_ORIGIN` | 公网入口 origin（回退同源/部署清单） | `https://6c3676ad.r16.cpolar.top`（随隧道） | 随实际入口 | 与 AUTHN_ORIGIN 同步 |
| `PORT` / `BIND_HOST` / `NODE_ENV` / `TZ` / `NODE_OPTIONS` | 监听/运行 | `3803` / 未设(0.0.0.0) / `production` / `Asia/Shanghai` / `--max-old-space-size=4096` | 不变 | 副本改 PORT/BIND_HOST=127.0.0.1 |
| `TOMORROW_DEMO_SESSION` | 受限演示会话（仅 demo 模式；authn 开启时 `/api/tomorrow/session` 返回 403） | `1`（.env.local 带入） | 可保留（authn 模式不生效） | 非 authn 环境才相关 |
| `DEEPSEEK_*` / `DASHSCOPE_API_KEY` / `GUARDIAN_TOKEN` / `CONNECTOR_TOKEN_SECRET` | 模型/语音/守护密钥 | 已配（不落盘值） | 不变 | 不打印、不写证据 |

### D. 聊天/工作/任务/内容（保留现状；开测不主动改）

| env | 当前（3803 实测） | 作用 | 回滚值（如需） |
|---|---|---|---|
| `TOMORROW_CHAT_RULE_CLARIFICATIONS` | `1` | 规则澄清反问 | `0` |
| `TOMORROW_CHAT_LONG_TASK_CONTEXT` | `1` | 长任务上下文 | `0` |
| `TOMORROW_CHAT_NATIVE_STREAM` | `1` | 原生流式适配 | `0` |
| `TOMORROW_CHAT_DETACH` | `1` | 断线续传（runBuffer；`/api/chat/runs/...`） | `0` |
| `TOMORROW_CHAT_FILES` | `1` | 聊天附件 | `0` |
| `TOMORROW_DOC_ENTITY` | `1` | 文档实体/版本 | `0`（旧行为每次新文件） |
| `TOMORROW_AGENT_TASKS` | `1` | 后台任务/派工 | `0` |
| `TOMORROW_HABITS` | `1` | 习惯/目标 API | `0`（404/隐藏） |
| `TOMORROW_RUNTIME_V1` | `1` | 能力注册表+统一 invoke | `0` |
| `TOMORROW_PLAN_V1` | `0` | 计划/规划器实验 | 保持 `0` |
| `TOMORROW_PROMPT_PREFIX_CACHE` / `TOMORROW_INTERRUPT_BUDGET` / `TOMORROW_CALC_TOOLS` / `TOMORROW_EVAL_INBOX` | `1/1/1/1` | 前缀缓存观察 / 打扰预算 / 计算工具 / 失败样本回流 | 各位 `0` |
| `TOMORROW_BUNDLE_LOOP` / `TOMORROW_THRESHOLD_TUNE` | `1/1` | 分钟打捆（只写建议）/ 天级调阈（影子；`APPLY` 未设） | 各位 `0` |
| `TOMORROW_ACT_OUTCOME_V2` / `_ADMISSION_STATE_V2` / `_ADMISSION_VISIBILITY` / `_DELIVERY_OUTCOME_JOURNAL` / `_EVENT_CONTRACT_V2` / `_FAIR_FEED` / `_IMPORTANCE_LEDGER` / `_RELAY_V2` / `_SOURCE_RUNS` | 全 `1` | G3 链路可观测/归属/投递等 | 各位 `0`（保留缺省） |
| `TOMORROW_MODEL_FALLBACK` | `1` | 模型降级链 | `0` |
| `TOMORROW_STORE_MESSAGES` / `_USAGE` / `_AGENT_TASKS` | `dual/dual/dual` | 双写 JSON+SQLite（读 JSON 对账） | 改回 `json`/`sqlite` 需按迁移手册 |
| `TOMORROW_DS_FILES` / `_OCR_ENABLED` / `_SUITE_WEB_TOOLS` / `_TASK_OFFICIAL_FETCH` / `_CONNECTORS_V1` | 全 `1` | 文件/OCR/联网/抓取/连接器 | 各位 `0` |

### E. 定时/通知/观测（按需，开测默认保留现状）

| env | 当前（3803 实测） | 作用 | 回滚/说明 |
|---|---|---|---|
| `ROUTINES_TICK` | `1` | 例程到点运行 | `0` → 停例程 tick（已有例程保留） |
| `TASK_REAPER_TICK` | `1` | 任务租约回收 | `0` |
| `TASK_RETRY_BACKOFF` | `1` | 任务失败重试退避 | `0` |
| `TOMORROW_WORK_DELIVERY_TICK` | **未设**（缺省关） | 独立 30s 到点投递 tick；关闭时 `GET /api/tomorrow/notifications` 仍惰性补发（本轮 smoke 已验证补发 1 次且去重） | 要“准点主动推送”才设 `1`；`0` 关闭 |
| `TOMORROW_VERIFIER` / `_PROACTIVE_SHADOW` / `PUSH_JUDGE_DRYRUN` / `LABEL_PRODUCER_ENABLED` / `TCK_*` | `1/1/1/1/...`（inject 原值） | 校验/主动影子/推送 dry-run 等 | 保留现状，非本轮范围 |
| `SCHEDULER_ENABLED` | **未设**（3803 实测无；start-3803 不设） | 部分模块/日志使用；`loopScheduler` 在 `server-3803.js` 无条件启动，`auto_memory_sweep` 仅由 `TOMORROW_EXTRACT_AUTO_APPLY=1` 门控、`work_delivery` 由 `ROUTINES_TICK/MANAGE_BYPASS/WORK_DELIVERY_TICK` 门控 | 保留现状；别把它当 auto_memory 开关 |

> 以上“当前”除标注“未设”外均来自 `r1-env-3803-peb-readonly.json`（真实进程 env）；未列出的键=本次未改/未抓，按 `docs/env-registry.json` 原值。

## 4. 规则契约素材（P1-2）

### 4.1 跨会话同句策略（保持现状，写进契约；不擅自改全局去重）

- 幂等键 = **同 owner + 同会话 `conversationId` + 同规范化标题（去空白/去尾标点/小写）+ 未关闭**（`disposition` 不在 `done/completed/cancelled/canceled`，且 `status` 不在 `cancelled/canceled`）。
- **同会话**同句重发/重试 → 返回 `duplicate:true`（「这条待办已经在任务页里了：…——没有重复建」），不再调 `createTask`，无 `events`。
- **不同会话**同句 → 各建一条（fresh 对照/新会话正常）。例：`main` 建「把报销单交给财务」后，在 `r6-a-model` 会话再说同句仍可建（本轮 smoke `cold.model_task` 与跨会话断言均验证）。
- **已完成/已取消不挡新建**：同会话已有同标题但 `done/completed/cancelled/canceled` → 允许新建。
- 实现位置：`server/tomorrow/application/chatTasks.js:44-65`（`normalizeTaskTitle` / `isClosedTask` / `findExistingTask`）；本轮只在 `chat-task-rule.test.mjs` 增补断言，未改逻辑。若要全局去重（跨会话同句只留一条）需产品拍板，本次**不做**。

### 4.2 确定性范围不扩大（边界锁定，新增 6 个 test 共 13 pass）

| 输入 | 路由/结果 | 说明 |
|---|---|---|
| `明天8点半提醒我上课` / `提醒我明天8点半上课` | `event`（`ak7-event-reminder`，`workAction.kind=event`，rule 分支、无 tools） | 裸提醒**不**进确定性待办（`deterministicTaskEligible=false`） |
| `帮我查一下明天的天气，如果下雨就提醒我带伞` / `先帮我记一下，等我查完天气再提醒我带伞` | `task` 意图但 `workAction=undefined`，走模型工具链（tools 保留，`requestMode!=rule`） | 复合/条件句不抢跑（`TASK_RULE_COMPOUND`） |
| 否定/引用：`没有记进待办`、`并没有记进待办`、`没有把这件事记进待办`、`我没有说已经记进待办里了`、`我不能说『已经记进待办里了』`、`“已经记进待办里了”只是引用`、`「已经建好待办」只是示例`、`你记进待办里了吗？`、`还没建好，稍后再试。` | `taskUnbackedClaim(...) === null` | guard 不误伤；真实声称（`已经记进待办里了`/`已建好待办「交报销单」。`/`记好了，去任务页看吧。`/`已帮你记好了。`）仍命中 |
| `帮我记一件事。` / `帮我记一件事` | `chat`（`ak7-chat-fallback`），无 `workAction`，走模型路径 | 泛指“记一件事”不被待办接管；`deterministicTaskEligible=false` |
| `记住：我喜欢猫` / `帮我记一下，我喜欢猫` | `memory`（`ak7-memory-statement`），无 `workAction`，走模型路径 | 明说“记住/记一下”仍是 memory（第二句 `deterministicTaskEligible` 可能 true，但路由已是 memory，不接管） |
| `帮我记一件待办：周五前把报销单交给财务` 等 | `task` + `workAction.kind=task` + `requestMode=rule` + 无 tools | 显式待办确定性建任务 |
| `周五前把报销单交给财务` / `帮我查一下明天天气` | 无 marker：前者 task/time-action 交模型工具链；后者 chat 请求 | 不扩大确定性范围 |

### 4.3 `TOMORROW_CHAT_TASK_RULE=0` 回退（guard 仍生效）

- `prepareReply` 不再返回 `workAction`（显式待办句仍 `intent=task, reasonCode=ak7-task-explicit`，但 `requestMode` 非 `rule`，`tools` 保留）→ 由模型调 `task_create`。
- **guard 不依赖该开关**：`reply.js:1328-1341` 在 task 意图轮、本轮无成功 `task_create`/确定性任务成果时，若最终文本命中 `taskUnbackedClaim` → 追加 `TASK_UNBACKED_CLAIM_NOTE` 更正并 `emit('chat.claim',{claim:'task_create_receipt_unbacked',corrected:true})`（P1-E 落 judgments；不存原文）。`taskUnbackedClaim` 行为由单测锁定（§4.2）。
- 其它确定性分支（event/routine/document/past-time/ask-date/taboo）不受 `TOMORROW_CHAT_TASK_RULE` 影响。

### 4.4 代码/测试位置

- `server/tomorrow/chat/reply.js:191-224`（`taskRuleEnabled` / `deterministicTaskEligible` / `taskUnbackedClaim`）、`846-854`、`913-949`、`1328-1342`。
- `server/tomorrow/application/chatTasks.js`（标题/时间派生、幂等、诚实失败、receipt=落库）。
- `server/tomorrow/chat-task-rule.test.mjs`：原 7 test + 第六轮新增 6 test = **13 pass / 0 fail**（`node --test server/tomorrow/chat-task-rule.test.mjs`）；既有断言期望未改。**p5 计数 +6**，由 lead 刷新 manifest。
- `docs/env-registry.json` 已登记 `TOMORROW_CHAT_TASK_RULE`（default `"1"`，stage beta，owner dsh，since 2026-12-14）。

## 5. 行为验证口径（不只是看 env）

| 判据 | 期望（副本/内测） | 证据/方式 |
|---|---|---|
| 规则开 | 显式待办句 → 0.4–0.9s 级（warm 可能 0.25–0.45s，远快于模型）、SSE 有 `tool.started/task_create via:"rule"` + `tool.result ok:true`、**无 `loop.round`**、无 `chat.claim`、回复「已建好待办…」、任务列表新增且 disposition=pending | `r6-new-account-smoke.json` `cold.rule_task`：实测 275–313ms（更早 229/440ms），noLoop=true，taskId 已落库 |
| 规则关（=0） | 同样输入不再走 rule（无 `via:"rule"` 的 tool.started；模型可能 `loop.round`+`task_create`）；若模型空口声称「已记进待办」而没落库 → 纠正 + `chat.claim` 事件；`taskUnbackedClaim` 单测仍 pass | 单测 `R1 回退：…` + 真机（副本设 0 重启后同一句） |
| AUTO_COMMIT | main 陈述 → `memory.updated via:"auto"`，/memory 出现 fact；问句/寒暄/请求不新增 fact | smoke `cold.greet/question/request/statement_autocommit`（实测 via=auto，fact「用户平时喜欢喝美式咖啡，不加糖。」） |
| SIDE_MEMORY | 非 main 会话陈述/记住 → `source=side:<conversationId>` fact | 基线实测（probe）：`side:probe-c1`/`side:probe-s`；smoke 主链路刻意用 main 保持纯净，环境证据注记 |
| EXTRACT_AUTO_APPLY | POST /extract 生成的普通 pending 在 30s sweep 内落 fact 且 pending 移除；hold 候选（问句/寒暄/请求）留 pending 带 `holdReason/nonStatement`；禁忌留待确认 | smoke `cold.extract_*`；R2 单测；真机待 lead R2 证据 |
| 质量 | 显式记住后 `/memory/quality` 200 且 total 正常（≥ 事实数）；未触发重写时无 `quality.precheck` | smoke `cold.explicit_remember.quality` |
| 三开关齐开 | 三者 env=1 且行为同时可见（上） | `r6-new-account-smoke.json` `environment.probes` |

## 6. 回滚开关清单（按“最小破坏”顺序）

| 场景 | 改动（精确值） | 生效方式 | 回滚后验证 |
|---|---|---|---|
| 仅规则分支异常（假回执/慢/标题解析） | `TOMORROW_CHAT_TASK_RULE=0` | 推荐经启动 env 注入后**重启** 3803（`start-3803.ps1 -Restart`，由 lead/运维执行；不要热改 prod 脚本） | PEB 读 `TOMORROW_CHAT_TASK_RULE=0`；发显式待办句：无 `via:"rule"`；guard 更正仍可能触发（`chat.claim`） |
| 自动记忆写脏/候选堆积（AUTO_COMMIT / SIDE / EXTRACT_AUTO_APPLY） | `TOMORROW_MEMORY_AUTO_COMMIT=0`、`TOMORROW_SIDE_MEMORY=0`、`TOMORROW_EXTRACT_AUTO_APPLY=0`（可单独关；EXTRACT_AUTO_APPLY 是后台清扫门） | 重启 3803 | PEB 三键=0；发陈述 → 不再 `memory.updated via:auto`、facts 不增；extract pending 不再自动落库（GET 仍可读/确认）；已有 facts 不回滚（如需数据回滚走备份恢复，另行评估） |
| 质检/重写异常（误改口/延迟） | `TOMORROW_QUALITY_V1=0` | 重启 3803 | PEB=0；聊天只走 reply.js 版本，无 quality 重写 |
| 工具循环/成本异常 | `TOMORROW_CHAT_TOOL_LOOP=0`；或降 `TOMORROW_CHAT_RATE_MAX` / `DAILY_TOKEN_BUDGET` | 重启 3803 | PEB 读值；模型工具链不跑（规则分支仍可建待办/事件/例程） |
| 模型整体故障 | `REAL_MODEL_ENABLED=0` | 重启 3803 | 走 mock/规则；仅应急 |
| 鉴权/账号模式异常 | **不要**把 `TOMORROW_AUTHN_ENABLED` 设 0（会退单 owner/失隔离）；应回滚到上一版部署或修 authn DB 副本 | 运维 | — |

> 说明：多数开关在调用时读 `process.env`（如 `taskRuleEnabled()` / `autoCommitEnabled()` 每次调用），但 `server-3803.js` 的 `Set-ProdEnv` 只在启动时执行；且内测/审计以真实进程 env 为准，**回滚一律改启动注入 + 重启 + PEB 复核**，不靠临时热改。

## 7. 需要 lead 落地（我未改生产脚本/未重启）

1. 在 `C:\todaycap\inject-switches.ps1` 增加（建议放在 AUTO_COMMIT/EXTRACT_AUTO_APPLY 附近）：
   ```powershell
   $env:TOMORROW_CHAT_TASK_RULE='1'
   $env:TOMORROW_SIDE_MEMORY='1'   # 现在只在 start-3803.ps1；并入 inject 防换启动器丢失
   ```
   （`TOMORROW_QUALITY_V1=1` / `AUTO_COMMIT=1` / `EXTRACT_AUTO_APPLY=1` 已在 inject 内，保留；`start-3803.ps1` 已设 `SIDE_MEMORY`，可保留/去重。）
2. 或在 `start-3803.ps1` 的 `Set-ProdEnv` 显式加两行（与 SIDE_MEMORY/QUALITY 放一起）；两种都做最稳。`scripts/ops/runtime-switches.json` 若仍是受管清单，建议同步补 `TOMORROW_CHAT_TASK_RULE: "1"`、`TOMORROW_SIDE_MEMORY: "1"`、`TOMORROW_EXTRACT_AUTO_APPLY: "1"`（当前缺）。
3. 注入后由 lead/运维重启 3803，并用 §2 PEB 命令确认：
   - `TOMORROW_CHAT_TASK_RULE` 出现在 `keys` 且 `= "1"`、`missing` 不含它；
   - `TOMORROW_MEMORY_AUTO_COMMIT=1`、`TOMORROW_SIDE_MEMORY=1`、`TOMORROW_EXTRACT_AUTO_APPLY=1`、`TOMORROW_CHAT_TOOL_LOOP=1`、`TOMORROW_QUALITY_V1=1`、`REAL_MODEL_ENABLED=1`、`TOMORROW_CHAT_RATE_MAX=20`、`TOMORROW_CHAT_DAILY_TOKEN_BUDGET=5000000`、`STORE_DATA_DIR=C:\todaycap\view-data`、`TOMORROW_AUTHN_DB=C:\todaycap\view-authn\authn.sqlite`、`TOMORROW_AUTHN_ENABLED=1`。
   - 更新 `r1-env-3803-peb-readonly.json`（重跑 §2 命令覆盖）并在交付说明记录新 PID/时间。
4. 回滚演练只需在副本验证（生产不演练）；`TOMORROW_CHAT_TASK_RULE=0` 的回退行为已有单测锁定（§4.3）。
5. `start-all.ps1` 若仍会被用于重启/巡检：它缺 SIDE_MEMORY/QUALITY_V1/TASK_RULE，建议标注废弃或补齐；内测统一 `start-3803.ps1`。

## 8. 未做 / 风险

- 我**没有**修改 `inject-switches.ps1` / `start-3803.ps1` / `start-all.ps1` / `runtime-switches.json` / `env-registry.json`（除 R2/R3 自改外），也没有重启/写生产 3803；注入与重启由 lead/运维完成。因此 §1 的“TASK_RULE 缺失、SIDE_MEMORY 不在 inject”在 lead 注入前仍是现状。
- `--allowed` 生产 3803 的 `TOMORROW_WORK_DELIVERY_TICK` 未设：到点通知依赖读时惰性补发（smoke 已验证 1 次补发+去重）；若内测要求“到点主动推送”，需单独评估开 `TOMORROW_WORK_DELIVERY_TICK=1`（本轮未改）。
- 3803 真实 env 抓取是时间点快照（PID 19132；10:33 被外部重启过）；注入后必须重抓复核，不能拿旧 JSON 当“已注入”。
- `TOMORROW_CHAT_TASK_RULE` 的缺省不是严格的 `=== '1'`，而是 `!== '0'`；若未来有人设 `false`/空串以为关掉会踩坑（已在 §1/§6 强调；本轮不改代码语义，避免扩大变更）。
- PEB 只读工具依赖 Windows/Python（仓库既有 `scripts/ops/read-process-env.py`）；非 Windows 环境需替代只读方法。
