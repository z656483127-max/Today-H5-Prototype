# 记忆系统开发文档

> 版本：v1.0（2026-12-09）
> 适用代码：`Today-H5-Prototype` 仓库（Node 24 / Next.js App Router / SQLite + JSON 双轨）
> 读者：接手本系统开发的前后端工程师
> 本文档描述**当前已实现的系统行为**，所有约定均可按文中命令复现。

---

## 0. 上手指南（第一次接触本项目先读这章）

### 0.1 技术栈

| 项 | 值 |
|---|---|
| 语言 | JavaScript（ESM，Node 24） |
| Web 框架 | Next.js 15 App Router（`app/api/**` 为后端路由，`app/**` 为页面） |
| 生产启动方式 | `node server-3803.js`（自建 HTTP server 包 Next）或 `npm run start` |
| 存储 | JSON 文件（`memory.json` / `messages.json` / `extract-pending.json` / `relations.json`）+ SQLite（`app.sqlite`，WAL 模式） |
| 测试 | `node --test`（内置 test runner）+ 自定义质量门脚本 |
| 包管理 | npm（`package-lock.json`） |
| 运行环境变量 | `.env.local`（不进 git；模板见 `.env.example`） |

### 0.2 目录结构（只列与本系统相关的）

```
app/                          Next.js 路由（页面 + /api 后端接口）
  api/tomorrow/memory/        记忆读写接口
  api/tomorrow/extract/       候选接口
  api/tomorrow/nightly/       夜间整理接口
  api/chat/                   对话主接口（每轮记忆流程从这里进）
server/
  tomorrow/                   业务核心（分层见 §0.4）
    memory/                   记忆子模块（30+ 文件，见附录 A）
    application/              应用服务层（chat/memory/explicitMemory…）
    chat/                     对话流程（turn/context/reply/admission）
  store/                      存储适配（JSON + SQLite 双轨）
  ports/                      模型/上下文预算等端口
lib/                          提示词、模型调用、通用工具
evals/memory/                 记忆基准题集与跑分器
scripts/                      运维/测试脚本（run-p5.cjs、ops/…）
public/                       前端静态页（tomorrow.html 等）
docs/                         文档（本文件所在）
```

### 0.3 本地跑起来

```bash
# 1. 装依赖（Node 24）
npm install

# 2. 配环境变量（最少）
#    .env.local 里至少需要：DEEPSEEK_API_KEY（真模型相关功能）
#    其余见 .env.example / docs/env-registry.json

# 3. 开发模式（端口 3000，热更新）
npm run dev

# 4. 生产模式（端口 3803，无热更新）
npm run build && node server-3803.js

# 5. 健康检查
curl http://127.0.0.1:3803/api/health
curl http://127.0.0.1:3803/api/health?detail=1   # 后台回路状态
```

数据目录默认在仓库旁（生产 `C:\todaycap\view-data`），可用 `STORE_DATA_DIR` 覆盖；删除数据目录 = 重置记忆（测试时常用临时目录）。

### 0.4 代码分层规则（改代码前必读）

代码按依赖方向分层，**上层可以 import 下层，反向不行**（有架构门禁测试）：

```
L4 入口      app/api/**（route.js）、server-3803.js
L3 应用      server/tomorrow/application/**、chat/**
L2 领域      server/tomorrow/memory/**、judge/** 等业务模块
L1 端口      server/ports/**（模型、预算等外部依赖抽象）
共享契约     shared-contract（纯函数/常量，任何层可 import）
```

**实践含义**：
- 记忆业务逻辑写在 `server/tomorrow/memory/**`；
- 接口路由只做"解析请求→调应用层→返回 JSON"，不写业务逻辑；
- 模型调用统一走 `lib/llm.js` / `server/ports`，不要在业务里直接 fetch；
- 新增文件要在 `server/tomorrow/archtest/fiveLayers.mjs` 登记层归属，否则架构门禁红。

### 0.5 调试方法（记忆相关）

```bash
# 单测单个文件（快速反馈，推荐日常用）
node scripts/dev/one-test.cjs server/tomorrow/memory/inject.test.mjs

# 记忆专项全部
node --test server/tomorrow/memory/*.test.mjs

# 全量门禁（提交前跑；约 1-3 分钟）
npm run test:p5

# 看某轮记忆注入了什么、用了几条、为什么降级
#   → 对话响应 turn.started 事件里的 memories 字段（mode/budget/omittedMessages）
#   → 服务端日志 view-out.log / view-err.log（按 requestId 关联）

# 看后台回路（夜间整理/画像/检索注有没有跑）
curl 'http://127.0.0.1:3803/api/health?detail=1'
```

**典型问题定位顺序**：数据在不在（读 `memory.json`）→ 注入带没带（`turn.started.memories`）→ 模型回答对不对（看 prompt 与回答）→ 是不是开关关着（对照 §9）。

### 0.6 提交前检查清单

```
1. 相关单测通过
2. npm run test:p5 全绿（含架构门禁/隔离检查）
3. 新增测试登记进 package.json 的 p5TestFiles + scripts/p5-manifest.json
4. 新增 env 在 docs/env-registry.json 登记
5. 不提交 .env.local / 数据目录 / 密钥
```

---

## 1. 系统概述

记忆系统让助手在跨会话、跨天的情况下保持对用户的了解，并让用户能查看、纠正、删除这些了解。

**能做什么**：
- 用户在对话中明说"记住 X"→ 当场写入，下一句话即可用；
- 用户顺口说的话 → 抽取为"待确认候选" → 用户确认后成为事实；
- 用户的新说法让旧事实过时 → 旧事实标记失效但不删除，可撤回；
- 为每条用户原话生成一行检索注，提高长历史下的召回率；
- 按用户当前生效事实生成"我对你的了解"画像（模型写、带依据）；
- 每轮对话只把相关的记忆注入模型上下文，受固定预算约束；
- 提供管理界面（记忆页）与 9 个 HTTP 接口供查看/确认/纠正/删除；
- 夜间定时整理（规则重整 + 推断）与"今日推断可确认"闭环。

**不做什么**（边界）：
- 不自动把"顺口说的话"变成事实（必须用户确认，显式"记住 X"除外）；
- 不删除被取代/失效的事实，只标记（可追溯、可撤回）；
- 不把全部记忆塞进上下文（常驻 + 索引 + 按需检索三段式）；
- 高敏内容（健康/财务/证件/他人隐私）不进常驻、不进索引、不进画像。

---

## 2. 术语

| 术语 | 含义 |
|---|---|
| 候选（candidate） | 从对话抽取出来、尚未确认的记忆条目，存 `extract-pending.json` |
| 事实（fact） | 用户确认或明说的记忆条目，存 `memory.json` 的 `facts[]`，是唯一权威 |
| 生命周期（lifecycle） | 事实的成熟度：候选 → 生效 → 可能过时 → 被取代 → 冷归档 → 删除 |
| 对账（reconcile / M1） | 新说法让旧事实不再是现状时，标记旧事实失效（不删除） |
| 检索注（gloss / M2） | 为用户每句原话生成的一行索引注，只进检索索引，不给对话模型看 |
| 画像（summary / M3） | 由模型按当前生效事实写的"我对你的了解"分段文本 |
| 常驻段 | 每轮固定注入的画像/关于我/关于你/索引等 |
| 检索段 | 按本轮问题动态查出的记忆（≤5 条） |
| tier / 生命周期 / 置信度 | 均为**读时派生**，不落库 |

---

## 3. 存储架构

三种介质分工，`memory.json` 是事实唯一权威：

| 层 | 载体 | 说明 |
|---|---|---|
| 用户消息 | `messages.json` | 每轮对话原文（按 owner 隔离） |
| 候选 | `extract-pending.json`（+ 打开管线时 `app.sqlite` 的候选表） | 未确认的记忆条目 |
| 事实（权威） | `memory.json` 的 `facts[]` / `histories[]` / `archive[]` / `profiles[]` / `erasures[]` / `nightlyRuns[]` | 已确认记忆 + 版本历史 + 归档 + 画像 + 删除墓碑 + 夜间运行记录 |
| 检索索引 | `memory.json.fts.sqlite`（侧车） | FTS5 全文索引，可重建，派生缓存 |
| 关系图 | `relations.json` | 人物/实体节点与关系边（带有效期） |
| 事件/投影 | `app.sqlite` 的 `tomorrow_events` / `tomorrow_projections` | 行为事件与投影，供判断层消费 |

数据落盘目录默认 `<STORE_DATA_DIR>`（生产为 `C:\todaycap\view-data`），可通过 `TOMORROW_MEMORY_PATH` / `TOMORROW_EXTRACT_PATH` 覆盖。

**并发与一致性**：所有写操作经 `createMemoryStore().save()` 单点构造；CAS 语义 `(factId, version)`，`version` 每次递增；更新原位替换、新建 push 到尾部；写失败回退不影响对话。

---

## 4. 数据模型

### 4.1 事实（`memory.json` 的 `facts[]`）

落库 35 个字段，由 `server/tomorrow/memory.js` 的 `save()` 一处生成：

| # | 字段 | 类型 | 必填 | 含义 |
|---|---|---|---|---|
| 1 | `factId` | string | ✔ | 主键，`fact-<uuid>`，跨版本稳定，删除后不复用 |
| 2 | `actor` | string | ✔ | 归属账号（owner），跨账号拒绝 |
| 3 | `text` | string | ✔ | 正文，trim 后非空 ≤1000 字 |
| 4 | `scope` | enum | ✔ | `global` / `theme`（需 theme）/ `task`（需 taskId） |
| 5 | `theme` | string | 条件 | scope=theme 时必填 |
| 6 | `taskId` | string | 条件 | scope=task 时必填 |
| 7 | `subject` | enum | | `self` / `agent` / `other`，默认 self |
| 8 | `certainty` | enum | | `stated`（用户明说）/ `confirmed`（确认）/ `denied`（否认）/ `inferred`（推断） |
| 9 | `source` | string | | 来源标签，如 `对话 · 你说的` / `对话抽取 · 你确认的` / `夜间整理 · 你确认的` |
| 10 | `provenance` | string | | 来源类型，如 `user_statement` |
| 11 | `type` | enum | | `fact` / `taboo`（禁提） |
| 12 | `domain` | string | | 领域标签（健康/财务/工作…），用于高敏过滤 |
| 13 | `expiresAt` | number\|null | | 失效时间戳（ms）；null=长期有效 |
| 14 | `lastRefreshedAt` | number | | 最近刷新时间 |
| 15 | `decay` | number | | 衰减权重（派生用到） |
| 16 | `version` | number | ✔ | 版本号，CAS 依据 |
| 17 | `createdAt` / `updatedAt` | number | ✔ | 创建/更新时间 |
| 18 | `evidenceAt` | number | | 证据发生时间 |
| 19 | `heat` | number | | 热度（使用累计） |
| 20 | `confidenceBasis` | object | | 置信度依据 |
| 21 | `hashes` | object | | 四哈希（内容指纹/指纹链） |
| 22 | `title` | string | | 短标题 |
| 23 | `outdatedSlots` | array | | 已过时的属性槽 |
| 24 | `slotPrevExpiresAt` / `slotReviewedAt` / `slotRestoredNote` | number/string | | 槽位对账审计 |
| 25 | `supersededBy` | string\|'statement' | | 被谁取代（新 factId 或"新说法"） |
| 26 | `supersededNote` / `restoredNote` | string | | 取代/恢复说明 |
| 27 | `sensitivity*` | object | | 敏感度分级标签（高敏过滤依据） |
| 28 | `inferenceBasis` | object | | 推断依据（夜间推断） |
| 29 | `profileKey` | string | | 画像归属键 |

**读时派生（不落库）**：`tier`（生命周期档位）、`lifecycle`、`confidence`、`slots`（属性槽视图）——每次读时由 `tier.js` / `confidence.js` / `slots.js` 计算。

**高敏字段**：`sensitivity` 分级 + `domain` 决定是否进常驻/索引/画像。

### 4.2 候选（`extract-pending.json` 的 `pending[]`）

```
{ id, actor, text, type, scope, domain, subject, certainty, source, originText, at }
```

只存结构化字段，不是完整事实；确认后走 `store.save()` 转事实。

### 4.3 关系图（`relations.json`）

- 节点：人物/实体（`personEntity.js` 实体校验后写入）
- 边：关系（带有效期 `expiresAt` 与证据）
- 用途：关系检索（R1b 1 跳）——**默认关闭**，需 `TOMORROW_RELATION_EXTRACT=1`

### 4.4 属性槽（slots）

**规则槽 4 个**：`name`（称呼）/ `city`（城市）/ `job`（工作）/ `diet`（饮食/身材）。

**属性槽 10 个**（18 个别名收敛）：`车牌` / `生日` / `手机号` / `邮箱` / `住址` / `公司` / `学校` / `血型` / `工号` / `微信号`。
句式：`(我|本人)?(的)(属性)(是|为|改成|换成了|：) 值`（值 1–30 字）。

**对账规则**：同槽新值覆盖旧值 → 旧事实标 `outdatedSlots` + `slotPrevExpiresAt`（不删除，可撤回）；取不出值 → 视为未知，按"可能变了"处理（不误判失效）。

**反例守卫**：`notCity()` 排除机构词（"我在一家电商公司做产品经理"不判城市槽）。

### 4.5 版本历史 / 归档 / 墓碑

- `histories[]`：每次变更的版本快照（可回看）
- `archive[]`：冷归档（衰减到阈值后移出常驻，仍可检索）
- `erasures[]`：删除墓碑（含指纹，防止被重新召回）
- `nightlyRuns[]`：夜间整理运行记录（runId/窗口/条数/truncated/快照 sha256）

---

## 5. 生命周期

```
候选（extract-pending）→ 在册（facts，active）→ 可能过时（expiresAt 临近）
  → 被取代（supersededBy，不删除）→ 冷归档（archive）→ 删除（facts 移除+墓碑）
```

| 状态 | 判定 | 存储表现 | 是否注入 |
|---|---|---|---|
| S0 候选 | 在 `pending[]` | 仅候选列表 | 否 |
| S1 生效 | `expiresAt===null 或 >now` 且未过夜间推断指纹 | `facts[]` 在册 | 是（受 tier/敏感度约束） |
| S1a 否认 | `certainty==='denied'` | 在册（保证据） | 永不注入；同键肯定事实一并失效 |
| S1b 禁忌 | `type==='taboo'` | 在册 | 只出主题名，不出内容 |
| S2 过时 | `expiresAt <= now` | 在册 | 不常驻；检索可带出（降权） |
| S3 被取代 | `supersededBy` 非空 | 在册 | 不注入；记忆页"已过时"列表可撤回 |
| S4 冷归档 | 衰减/热度低于阈值 | `archive[]` | 只可检索 |
| S5 删除 | 用户删除/夜间物理清理 | 移除 + `erasures[]` 墓碑 | 永不注入（指纹防召回） |

夜间整理（每天 03:00）执行：规则重整（合并/去重/压缩）+ 推断生成（模型可关）+ 过期物理清理。

---

## 6. 写入流程

### 6.1 总时序（每轮对话）

```
POST /api/chat
  ├─ 用户消息落库（messages.json）
  ├─ 事件观察（旁路，不阻断）
  ├─ ① 显式记忆：rememberExplicit（纯规则，0 模型，回复前写库）
  ├─ ② 读取注入（见 §7）——本轮已带上①
  ├─ ③ 生成回复 → 保存 assistant 消息
  ├─ ④ 回复后记忆维护（每轮 1 次合并模型调用）：
  │     M1 对账（新说法失效旧事实）+ M2 检索注 + P1 敏感度标签/槽位复核
  └─ ⑤ 候选抽取（extract-pending；模型/规则双路）+ 画像预写（必要时）
```

**模型调用成本**（默认配置）：显式记忆 0 次；维护 1 次（M1+M2 合并）；补注每轮 0–N 次（`TOMORROW_MEMORY_GLOSS_BACKFILL`）；抽取默认关（`TOMORROW_EXTRACT_MODEL`）；画像按需 1 次（10 分钟节流）。

### 6.2 显式记忆（"记住 X"，零模型）

**触发规则**（纯规则）：
- 触发词：`记住|记牢|记得`，可带 请/帮我/你/要 + 语气词
- 位置：句首（允许"对了/另外/还有/顺便"前缀）
- 排除：疑问/回忆句、带时间动作（"记住明天三点开会"判任务）、禁忌句（"别再提…"）
- 正文 2–300 字
- 恒启用，不受任何开关影响

**写入**：`save(actor,{text, scope:'global', certainty:'stated', source:'对话 · 你说的'})`。
- 同文重复 → `op:'duplicate'`（不重复写）
- 同属性槽新值 → 旧值随回执返回 `slotUpdates`（"以前的X不用了"）

### 6.3 候选抽取

- 触发：每轮回复保存后（规则轮 `requestMode==='rule'` 跳过）
- 路径：`TOMORROW_EXTRACT_MODEL=1` → 模型抽取；否则规则模板句 + `screenMemoryWorth` 判定
- 产物：写入 `extract-pending.json` 的 `pending[]`（去重/CAP/升级）
- 候选不自动落库（必须用户确认）

### 6.4 确认（候选 → 事实）

- 单条确认：`POST /api/tomorrow/memory`，`source='对话抽取 · 你确认的'` + `certainty='confirmed'`；候选已消失 → 409
- 批量：`PATCH /api/tomorrow/extract {batch:[{id, decision:'ack'|'reject'}]}`（幂等）
- 确认后：去重 → 规则槽位对账 → SQLite 投影

### 6.5 事实层对账（M1，新说法失效旧事实）

- 触发：每轮维护调用内（有可取代事实时）
- 原理：模型按**提示词清单内的事实编号**判定"新说法让哪条旧事实不再是现状"；只接受清单内编号，逐条去重
- 产物：旧事实 `expiresAt` 置为过去 + `supersededBy='statement'` + `supersededNote`（不删除）
- 撤回：记忆页"还是旧的对"→ 清 `supersededBy`、恢复 `expiresAt`、留 `restoredNote`
- 开关：`TOMORROW_MEMORY_SUPERSEDE`；上限 `TOMORROW_MEMORY_OUTDATED_MAX`
- 规则槽位对账（关系/属性槽）不依赖模型，恒生效

### 6.6 检索注（M2）

- 原理：每句用户原话后台一次小模型调用，结合最近 3 天至多 8 句写一行索引注
- 用途：**只进检索索引**，不给对话模型看、不当事实、不下发客户端
- 删除：原话删除时注一并清掉
- 门槛：原话总量 ≥ `min(TOMORROW_MEMORY_GLOSS_MIN_CHARS, EPISODE_ALL_CAP/2)` 才写注
- 补注：历史跨阈值前的旧原话每轮最多补 3 句（`TOMORROW_MEMORY_GLOSS_BACKFILL`）
- 开关：`TOMORROW_MEMORY_GLOSS`

### 6.7 画像（M3，「我对你的了解」）

- 触发：记忆页/每轮/纠正后；10 分钟节流 + 单飞
- 生成：模型按当前生效事实分 2–6 段写；**每段必须标依据事实编号，无依据段落丢弃**
- 存储：`profiles[]`（版本 CAS + 四哈希 + 依据事实 id 指纹）
- 陈旧判定：依据事实被改/删/过期/被取代 → 整份不展示，后台重写；仅新增事实 → 照常展示，10 分钟后补写
- 开关：`TOMORROW_MEMORY_SUMMARY`；页面触发可用 `TOMORROW_MEMORY_PROFILE_INLINE`

### 6.8 夜间整理

- 触发：每天 03:00（custom server；`GUARDIAN_TOKEN` 必须配置，否则 403）
- 内容：规则重整（合并重复/压缩/过期清理）+ 推断生成（模型可关）+ 回执（runId/窗口/处理条数/truncated/快照 sha256 可复算）
- 推断确认：推断活到观察日次日 24:00；记忆页"对/不对"——对→另存为确认事实（来源"夜间整理 · 你确认的"）；不对→撤下，同晚不再生成

---

## 7. 读取流程（每轮注入）

### 7.1 注入结构（system 消息，稳定→易变排序）

| 序 | 内容 | 上限 |
|---|---|---|
| 1 | 用户称呼 | 1 行 |
| 2 | 你的名字 | 1 行 |
| 3 | 【我对你的了解】画像 | 最多 6 段，每段 300 字 |
| 4 | 【关于我自己】（助手承诺） | 最多 8 条，每条 40 字 |
| 5 | 【工具偏好】 | 最多 8 条，每条 30 字 |
| 6 | 【关于你】（self 事实） | 最多 12 条，每条 40 字；禁忌只出主题名 |
| 7 | 【记忆索引】一行一条元数据 | 40 行、单行 50 字；同主题>3 条折叠 |
| 8 | 【本轮查到的记忆】 | 最多 5 条，每条 1000 字 |
| 9 | 当前时间 | 1 行 |

### 7.2 检索（按需，规则 + 一次读，无模型）

- 触发：索引有省略/原话走检索档 → 开只读工具 `memory_search`
- 引擎：FTS5（`MEMORY_FTS`）或线性扫——**结果一致**（`engine:'scan'` 降级）
- 分路：关键词 + 事件线（同会话邻句/稀有实体跨会话）+ 时间窗 + 检索注
- 融合：RRF（k=60，权重 text:1/relation:1/vector:0）已实现与单测，**生产读路径未启用**（未传 `fuse:true`）；关系分路需 `TOMORROW_RELATION_EXTRACT=1`（默认关）

### 7.3 预算与降级

- 动态段硬闸：**3500 字**；先装检索结果（逐条试算），剩余装索引（预留省略提示）
- 外层上下文：`full → lean（检索≤2条、无索引）→ none（无记忆段）`
- 降级原因必须上报：`fallbackReason ∈ {memory_section_limit, context_budget, memory_unavailable}`
- 不静默：`truncated` / `indexOmitted` / `retrievedCount` / `bytes` 全量上报；索引截断时追加"另有 N 条未列出"
- 高敏事实：不常驻/不进索引/不进画像，仅当轮检索可带出
- 已删记忆/原话：墓碑指纹挡住召回
- 记忆读失败：本轮无记忆段（`mode:'none'`），对话不阻断

---

## 8. HTTP 接口

统一口径：`runtime='nodejs'`；owner 从会话 cookie 解析，跨 owner 一律 403；写端点走 `ownerWriteSession` 限流；请求体 1 MiB 流式上限；错误信封 `{object:'error', code, message}`。

| # | 方法/路径 | 入参 | 出参 | 说明 |
|---|---|---|---|---|
| 1 | `GET /api/tomorrow/memory` | `scope`（必填）+ theme/taskId/type | `{ok, items:[fact]}` | 读事实 |
| 2 | `POST /api/tomorrow/memory` | `{text, scope, subject?, certainty?, type?, source?, expiresAt?, domain?, turn?}` | `{ok, fact, duplicate?, slotUpdates?, turnRecorded?}` | 写事实/确认候选（`factId/version` 出现→400） |
| 3 | `GET /api/tomorrow/memory/[id]` | `?view=history` | `{ok, fact}` 或 `{ok, versions, complete}` | 单条/版本历史 |
| 4 | `PATCH /api/tomorrow/memory/[id]` | `{mode:'taboo'|'fact'|'correct'|'insert'|'rename', version, text?}` | `{ok, fact}` | CAS 修改；版本不符 409 |
| 5 | `DELETE /api/tomorrow/memory/[id]` | `{mode:'clear', withRaw?}` 或 `{version}` | `{ok, removed, raw?}` | 删除（可连带原话+墓碑） |
| 6 | `POST /api/tomorrow/memory/[id]/refresh` | `{version, evidence?}` | `{ok, fact, changed:false}` | 刷新（追加证据，version+1） |
| 7 | `GET|POST /api/tomorrow/memory/summary` | GET 无参；POST `{text}` | `{ok, state, sections?…}` / `{ok, fact, duplicate, updating, sensitive}` | 画像读/改 |
| 8 | `GET|POST /api/tomorrow/memory/superseded` | GET 无参；POST `{factId}` | `{ok, items:[…]}` / `{ok, factId}` | 已过时列表/撤回 |
| 9 | `GET|POST|PATCH /api/tomorrow/extract` | GET `limit`；POST `{text, turn?, enqueue?}`；PATCH `{batch:[{id, decision}]}` | `{object:'extract', items, llmImplemented, rule}` 等 | 候选读/写/批量确认 |
| 10 | `GET /api/tomorrow/nightly/latest` | 无 | `{object:'nightlyDigest', digest:{runId, at, …}}` | 凌晨反思摘要（36h 内） |
| 11 | `POST /api/tomorrow/nightly/run` | 无/空体 | 运行结果 | 手动触发夜间整理（guardian 保护） |
| 12 | `POST /api/tomorrow/nightly/rebuild` | — | — | 重建记忆（guardian 保护） |

**注意**：`middleware.js` 的 `SCOPED_APIS` 白名单必须登记 `memory` / `extract` / `nightly` / `candidates` / `intent` 等根路径，否则账号模式下 404 `authn.route_unavailable`。

---

## 9. 配置开关

默认值以 `docs/env-registry.json` 为准。**成本影响**列 = 对模型调用/存储的影响。

### 9.1 特性/模型/调参

| 开关 | 默认 | 作用 | 成本 |
|---|---|---|---|
| `MEMORY_FTS` | `1` | FTS5 侧车；0→线性扫（结果一致） | 0 模型 |
| `TOMORROW_CHAT_EPISODES` | `on` | 情景原话注入 | 0 模型；关省 token |
| `TOMORROW_EPISODE_ALL_CAP` | `60000` | 原话总量≤此值→全量档，超→检索档（上限 400000） | 全量档吃 system token |
| `TOMORROW_EXTRACT_MODEL` | 关 | 1→模型抽取/判定 | 开→每轮 1–2 次 |
| `TOMORROW_EXTRACT_JUDGE` | `0` | 1→先判值不值得记再抽取 | +1 次/轮 |
| `TOMORROW_CANDIDATE_PIPELINE_ENABLED` | `0` | 候选即时车道（SQLite） | 占用本轮等待 |
| `TOMORROW_MEMORY_POSTTURN_MERGED` | `1` | M1+M2 合并 1 次调用；0→两次 | 默认省调用 |
| `TOMORROW_MEMORY_SUPERSEDE` | `1` | M1 对账开关 | 边际≈0 |
| `TOMORROW_MEMORY_OUTDATED_MAX` | 不限 | M1 每轮最多取代条数 | 不改调用数 |
| `TOMORROW_MEMORY_GLOSS` | `1` | M2 检索注开关 | 关省每轮 1+N 次 |
| `TOMORROW_MEMORY_GLOSS_BACKFILL` | `1` | 每轮补注 0–20 条 | 每多 1→多 1 次 |
| `TOMORROW_MEMORY_GLOSS_MIN_CHARS` | `3000` | 写注预热门槛 | 调高省成本 |
| `TOMORROW_MEMORY_STEWARD` | `1` | 维护内捎带敏感度标签+槽位复核 | ≈0 |
| `TOMORROW_MEMORY_SUMMARY` | `1` | M3 画像重写 | 关→0 次 |
| `TOMORROW_RELATION_EXTRACT` | `0` | 关系图抽取/检索分路 | 开→额外调用 |
| `TOMORROW_CHAT_CONTEXT_WINDOW` | 200k | 上下文窗口（16k–800k） | 决定注入预算 |
| `TOMORROW_MEMORY_POSTTURN_*` | 见 registry | 其他维护/限流参数 | — |

### 9.2 存储路径/运维

| 开关 | 作用 |
|---|---|
| `STORE_DATA_DIR` | 数据根目录 |
| `TOMORROW_MEMORY_PATH` | 事实库 JSON |
| `TOMORROW_EXTRACT_PATH` | 候选队列 JSON |
| `TOMORROW_EXTRACT_NEGATIVE_PATH` | 负反馈指纹库 |
| `GUARDIAN_TOKEN` | 夜间/内部端点保护令牌（必须强随机） |

---

## 10. 测试与基准

### 10.1 运行

| 场景 | 命令 |
|---|---|
| 单测 | `node scripts/dev/one-test.cjs <file.test.mjs>` |
| 全量门禁 | `npm run test:p5`（p5 清单 + 用例数校验） |
| 架构门禁 | `node --test server/tomorrow/archtest/*.test.mjs` |
| 题集校验 | `node evals/memory/validate.mjs` |
| 记忆基准 | `node evals/memory/run-memory-bench.mjs evals/memory/cases.json --k=1` |
| 全链路 | `npm run verify` |

### 10.2 基准（离线题集，已入库）

- **R1 题集**：`evals/memory/cases.json`（100 题：单跳 30 / 更新 20 / 时间 20 / 跨会话 20 / 拒答 10）
- **R2 题集**：`evals/memory/cases-r2.json`（19 题：更新 12 / 拼接 4 / 删除 3）
- **判定**：pass^k（连跑 k 次全对）+ pass@1；关键词判分 + 语义判官 + 编造判官三道
- **参考基线**（含 1500 句干草干扰）：R1 97/100、编造率 0.02、R2 19/19
- 题集格式见 `evals/memory/cases.example.json`（字段：id/type/explicit/sessions/question/expect{mustInclude 二维同义词组/mustNotInclude}/note）

### 10.3 覆盖重点（65 个记忆相关测试文件 / 409 用例）

- 写入：显式记忆/抽取/确认/批量/负反馈
- 维护：对账（M1）/检索注（M2）/敏感度（P1）/合并调用
- 读取：三档注入/预算/降级/主体隔离/denied 零泄漏/禁忌只出主题
- 画像：范围/白名单/stale/编辑
- 夜间：整理/推断/确认

---

## 11. 运维

| 项 | 做法 |
|---|---|
| 数据目录权限 | 仅运行账户 + Administrator 可读写（ACL 收紧脚本 `scripts/ops/privacy-harden-acl.ps1`） |
| 备份 | 备份 `view-data` 时需同时保护 `view-authn`（含密钥），或加密备份 |
| WAL | `app.sqlite-wal` 定期 checkpoint（`scripts/ops/sqlite-checkpoint.mjs`） |
| 健康 | `/api/health?detail=1` 查看 7 条后台回路状态（最近运行/连败/从未跑） |
| 容量 | 夜间整理附带容量体检；`memory.json` 单文件增长注意软上限 |
| 清理 | 用户删除=移除+墓碑（防召回）；夜间物理清理过期事实 |

---

## 12. 已知限制与扩展点

**限制**（当前实现）：
- RRF 融合已实现单测但生产读路径未启用；关系分路默认关
- 关系图需 `TOMORROW_RELATION_EXTRACT=1` 才参与检索
- 高敏事实只支持"不进常驻/索引/画像"，仍会进当轮检索（受预算）
- 向量检索权重 0（未接外部向量服务）
- 情景原话全量档上限 400000 字；超长历史靠检索档
- 画像常驻注入聊天未开（事实已逐条注入）

**扩展点**（按接口已预留）：
- 检索分路权重调整（`memory/fusion.js` 权重表）
- 新属性槽（`slots.js` 别名表）
- 新敏感度域（`steward.js` 规则表）
- 画像分段数/字数（`summaryService.js` 常量）
- 题集扩充（`evals/memory/cases.json` 结构）

---

## 附录 A：文件对照

| 职责 | 文件 |
|---|---|
| 事实存储/读写/CAS | `server/tomorrow/memory.js` |
| 属性槽 | `server/tomorrow/memory/slots.js` |
| 生命周期/档位 | `server/tomorrow/memory/tier.js` |
| 对账（M1） | `server/tomorrow/memory/outdated.js` |
| 检索注（M2） | `server/tomorrow/memory/gloss.js` |
| 画像（M3） | `server/tomorrow/memory/summary.js` / `summaryService.js` |
| 注入 | `server/tomorrow/memory/inject.js` |
| 检索 | `server/tomorrow/memory/retrieve.js` / `searchTool.js` / `fusion.js` |
| 情景原话 | `server/tomorrow/memory/episodes.js` |
| 维护合并 | `server/tomorrow/memory/maintenance.js` |
| 显式记忆 | `server/tomorrow/application/explicitMemory.js` |
| 候选 | `server/tomorrow/extractStore.js` |
| 确认 | `server/tomorrow/memory/extractConfirmation.js` |
| 夜间 | `server/tomorrow/nightlyRunner.js` / `memory/nightlyInference.js` |
| 接口 | `app/api/tomorrow/{memory,extract,nightly}/**` |
| 题集/跑分 | `evals/memory/**` |

## 附录 B：快速验证清单

```
1. node evals/memory/validate.mjs                    # 题集合法
2. node evals/memory/run-memory-bench.mjs evals/memory/cases.json --k=1 --limit=3   # 小批跑分
3. npm run test:p5                                   # 全量门禁
4. node --test server/tomorrow/memory/*.test.mjs    # 记忆专项
5. curl /api/health?detail=1                        # 回路健康
```

## 附录 C：AI 概念对照（传统后端开发视角）

本系统依赖大语言模型（LLM，如 DeepSeek）。如果之前没接触过，按下面理解：

| AI 术语 | 传统后端类比 | 本系统中的实际用法 |
|---|---|---|
| **LLM / 大模型** | 一个远程 RPC 服务 | 每次调用是一次 HTTPS 请求，输入文本、输出文本；有延迟（1-10 秒）、按 token 计费 |
| **prompt / 提示词** | 请求参数 | 每次调用拼的一段文本，包含指令+数据；本系统的 system prompt 由 `lib/prompts.js` 和各业务模块拼接 |
| **token** | 计费单位（约 1 汉字≈0.5-0.6 token） | 上下文长度和费用都按 token 算；本系统用 200k 窗口、输入预算约 17 万 token |
| **上下文 / context window** | 一次请求的最大报文长度 | 每轮只能带有限的历史+记忆；超了要裁——这就是"注入预算/降级"存在的原因 |
| **system prompt** | 请求头里的固定配置 | 每轮固定拼的一段：画像+关于你+索引+检索结果+当前时间（§7.1 九段） |
| **temperature / 温度** | 随机性参数 | 0=最确定（记忆抽取用 0），>0 更发散（对话用低温度） |
| **SSE / 流式** | HTTP chunked 长连接 | 聊天回复逐字返回；服务端事件 `turn.started` 在流开始时发出（带本轮记忆统计） |
| **tool call / 工具调用** | 服务端回调/子调用 | 模型可请求调用只读工具（如 `memory_search` 查记忆）；服务端执行后把结果再喂给模型 |
| **异步后台任务** | 消息队列消费者 | 回复发完后才跑记忆维护/候选抽取/画像，不阻塞用户 |
| **计费/配额** | 限流+账单 | 每次模型调用有输入/输出 token 成本；本系统有 16+ 开关可单独关掉各模型调用（§9.1 成本列） |

**给传统开发者的实操建议**：
1. **模型调用是慢且可能失败的远程调用**——所有模型调用都要有超时、失败降级（本系统规则：失败则退回规则/缓存/跳过，不阻断对话）；
2. **prompt 就是字符串拼接**——改动时注意拼接顺序稳定（影响缓存命中率）和长度预算（§7.3）；
3. **不要期待模型输出格式稳定**——本系统所有模型输出都经过解析+白名单校验（如画像必须标依据编号，无依据段落丢弃）；
4. **测试里的"判官"也是模型**——基准跑分有语义判官；跑分默认关判官（关键词口径），避免成本失控。

## 附录 D：数据流图（一轮对话的完整链路）

```
用户发消息
  │
  ▼
POST /api/chat ──► 用户消息落库 messages.json
  │
  ├─► ① rememberExplicit（纯规则，0 模型）
  │     命中"记住X" → memory.json facts[] 写入（certainty=stated）
  │
  ├─► ② 读取注入 prepareOwnerReply
  │     memory.json → 过滤(去 denied/禁忌/高敏) → tier 派生 → 排序
  │     → inject.js 拼 9 段 system 文本（硬闸 3500 字）
  │     → 检索（索引有省略时走 FTS/关键词/时间窗，最多 5 条）
  │     → 拼进第一条 system 消息
  │
  ├─► ③ 调 LLM 生成回复（流式）→ assistant 消息落库
  │
  ├─► ④ 回复后维护（1 次合并模型调用）
  │     M1 对账：新说法 → 旧事实标 supersededBy（不删）
  │     M2 检索注：本句原话 → 一行注（只进索引）
  │     P1 敏感度标签/槽位复核
  │
  └─► ⑤ 候选抽取（extract-pending.json）+ 画像预写（必要时）
        → 用户在记忆页确认 → POST /memory → 候选转事实

夜间 03:00（独立进程定时）
  → 重整（合并/压缩/过期清理）+ 推断生成（可关）
  → 写 nightlyRuns 回执（runId/条数/快照 sha）
  → 用户次日看"昨晚整理"摘要，对/不对确认推断
```

## 附录 E：典型开发任务（分步示例）

### E1. 加一个记忆字段（例：给事实加 `priority` 优先级）

```
1. 数据层：server/tomorrow/memory.js 的 save()（约 L757-810）
   加字段默认值（示例：priority: 0）
2. 接口层：app/api/tomorrow/memory/route.js 的 POST 解析加 priority
   （校验范围 0-3，非法 400）
3. 读取层：server/tomorrow/memory/tier.js 的排序函数把 priority 纳入
   （如果要影响常驻排序）
4. 测试：server/tomorrow/memory/ 对应 test 加用例（字段落库/读取/排序）
5. 登记：新测试进 package.json p5TestFiles + scripts/p5-manifest.json
6. 跑：node --test <你的测试> 然后 npm run test:p5
```

### E2. 加一个记忆接口（例：GET /api/tomorrow/memory/export 导出）

```
1. 新建 app/api/tomorrow/memory/export/route.js
   - 顶部 export const runtime = 'nodejs'
   - 统一鉴权：读 ownerFromSession（参考 memory/route.js 的 GET）
   - 业务调用：application/memory.js 加一个 exportAll(actor) 方法（只读）
2. 在 middleware.js 的 SCOPED_APIS 里确认 memory 根路径已登记（已登记则无需改）
3. 测试：新建 route 测试（参考 memory/route.js 的测试写法：
   直接 import route handler，构造 Request，断言 JSON）
4. 登记测试清单 + 跑全量
5. 文档：本文档 §8 接口表加一行
```

### E3. 加一个开关（例：TOMORROW_MEMORY_GLOSS_FORCE 强制写检索注）

```
1. 代码读取：在 server/tomorrow/memory/gloss.js 里读取
   process.env.TOMORROW_MEMORY_GLOSS_FORCE（用现有 env 读取风格，避免 new 一套）
2. 默认值：缺省关（不改行为）
3. 登记：docs/env-registry.json 加一条（名称/默认/说明/影响）
   —— env-registry 测试会校验"代码里读的 env 必须在登记表里"
4. 测试：加"关=旧行为、开=新行为"两条用例
5. 文档：本文档 §9 开关表加一行
```

**通用原则**：任何改动保持"默认关=旧行为不变"（灰度开关范式）；每改一处跑对应单测+全量门禁；新增文件要在架构登记表登记层归属。

