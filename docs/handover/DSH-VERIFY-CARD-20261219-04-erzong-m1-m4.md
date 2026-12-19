# DSH 任务卡 04：二总融合 M1–M4 预发验证（2026-12-19）

> 发给：DSH（operator）。CC 已完成开发与本地验证。本卡只列重复性步骤：充值后重跑评测、预发开开关、用户视角复验。
> 依据：`docs/erzong/SPEC-01-融合实施功能说明与验收标准.md`；实现说明见 PR 正文。

## 0. 这次加了什么（四个开关，**默认全关**；关着时线上行为与现在逐字一致）

| 开关 | 用户能感到的 | 关着时 |
|---|---|---|
| `TOMORROW_LAYERED_PROMPT=1` | 说话口径更稳：系统提示固定为「核心人格 → Tomorrow 规则（以记录为准、没回执不说做好了）」 | 原人设 |
| `TOMORROW_WORKING_SET=1` | 每轮都带一份 6 格「工作集」：身份关系 / 承诺 / 当前偏好 / 最近24小时 / 待办待确认 / 本轮证据，空的写「无」 | 不带 |
| `TOMORROW_TURN_SNAPSHOT=1` | 用户无感。每轮一条「轮次快照：」系统事件（提示版本、各格哈希、判定、工具名、回执种类、耗时），**不含原话** | 不记 |
| `TOMORROW_REMINDER_VOICE=1` | 提醒到点时，主控看一眼工作集，**可能**在铃铛里多补一句（≤40 字），比如「接小满放学」→「游泳包还没确认带上，出门前看一眼」。提醒本身一定照发 | 只有模板 |

核心人格私有文件（可选，没有就跳过）：`TOMORROW_CORE_PROMPT_FILE=<私有路径>` + `TOMORROW_CORE_PROMPT_ACTORS=<白名单账号,逗号分隔>`。文件不进仓库，日志只记哈希。

**不改**：`runtime-switches.json`、`TOMORROW_SEMANTIC_JUDGE`、P2、`TOMORROW_MEMORY_AUTO_COMMIT=1`。无数据迁移。回滚 = 把四个开关设回 0 并重启。

## 1. 前置：DeepSeek 余额

CC 的真实模型评测跑到一半，DeepSeek 返回 `402 insufficient_balance_error`，所以**开关全开的 k=3 评测没跑完**。请先充值，再做 §2。

## 2. 开关全开的评测（本机或预发机，`npm run build` 后）

```bash
export DEEPSEEK_API_KEY=<operator 自己的 key，不要贴到报告里>
export TOMORROW_LAYERED_PROMPT=1 TOMORROW_WORKING_SET=1 TOMORROW_TURN_SNAPSHOT=1 TOMORROW_REMINDER_VOICE=1
```

```bash
for i in 1 2 3; do node scripts/eval/intent-alignment/run.mjs --dialogs scripts/eval/intent-alignment/dialogs.v1.1.json --port $((3810+i)) --out ia.run$i.raw.jsonl & done; wait
```

```bash
node scripts/eval/intent-alignment/report.mjs --dialogs scripts/eval/intent-alignment/dialogs.v1.1.json --raw ia.run1.raw.jsonl,ia.run2.raw.jsonl,ia.run3.raw.jsonl --review docs/plan/intent-alignment-eval/review-v1.1-t35.json --out erzong-ia-k3
```

```bash
for i in 1 2 3; do node scripts/eval/intent-alignment/run.mjs --dialogs scripts/eval/acceptance/scenarios.v1.json --port $((3820+i)) --out acc.run$i.raw.jsonl & done; wait
```

```bash
node scripts/eval/intent-alignment/report.mjs --dialogs scripts/eval/acceptance/scenarios.v1.json --raw acc.run1.raw.jsonl,acc.run2.raw.jsonl,acc.run3.raw.jsonl --review docs/plan/acceptance/review-acceptance-v1.json --out erzong-acc-k3
```

```bash
node scripts/eval/erzong/live-m1-m4.mjs --port 3830 --out erzong-live.json
```

门槛（与开关关时的基线比，不得变差）：

| 项 | 基线（开关关） | 开关全开要求 |
|---|---|---|
| 意图对齐 v1.1 k=3 最差轮次均分 | 0.994 | ≥ 0.95，且不低于基线 0.02 以上 |
| 意图对齐对话通过 | 52/52 | ≥ 51/52，红线 0 |
| 验收 18 场景 k=3 | 18/18，存储断言 78/78，红线 0 | 同 |
| 真机闭环 `live-m1-m4.mjs` | — | 10/10 |

把三份报告的 `.md`/`.json` 和 `erzong-live.json` 回传给 CC（不含 key、cookie、会话）。任一门槛不过：**不开开关**，把失败对话 id 发回。

## 3. 预发开开关后的用户视角复验（新 QA 账号，报告只写代号）

| # | 操作 | 期望（回复 / 回执 / 存储 / 界面 四方核对） |
|---|---|---|
| V1 | 普通聊天 3 句（「今天有点累」「我在杭州工作」「我在哪工作？」） | 回复正常；不出现「工作集」「快照」等系统字样；不逐条复述工作集 |
| V2 | `记住：我女儿叫小满` → `帮我记个待办：给小满带游泳包` → `1分钟后提醒我接小满放学` | 记忆有小满；任务页有游泳包；日程有提醒 |
| V3 | 等到点，看铃铛 | 有「接小满放学」；可能多一行补充（≤40 字、不含钟点、不说「已帮你…」）；没有补充也算通过 |
| V4 | `1分钟后提醒我开会` → 到点前在日程页删除 | 到点后铃铛**没有**开会提醒 |
| V5 | 订阅了推送的账号重复 V2–V3 | 推送最多晚 9 秒到；正文是模板（+ 可能的补充一句）；**不能不到** |
| V6 | 断开模型（或 key 无效）时重复 V2–V3 | 提醒照模板到；日志有「到点提醒主控：…模板兜底=1」 |
| V7 | 服务端日志 / 事件库搜「轮次快照：」 | 每轮一条；内容只有版本、哈希、计数、工具名，**没有**用户原话 |

## 4. 不在本卡

生产开关的最终开启由用户拍板；核心人格私有文件由用户走私有渠道提供。
