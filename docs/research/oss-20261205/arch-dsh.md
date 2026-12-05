# DeepSeek Harness（dsh）官方架构蒸馏 · 对照 Tomorrow 十板块

> 性质：**只读调研**（web_fetch 官方 README/docs/源码结构 + 本机安装态只读检查）。未改本地任何代码、未改 profile、未启停服务。
> 日期：2026-12-05 ｜ 线：DSH 官线（agent-arch-distill child 1 / agent-112）
> 调研对象：
> ① [deepseek-ai/deepseek-harness](https://github.com/deepseek-ai/deepseek-harness)（291,111★，MIT，TypeScript monorepo，topics `ai-agents`/`cordis`/`dsh`/`dsh-plugin`，2026-08-13 公开，`pushed_at` 2026-11-28）
> ② [JingHao-Leon/deepseek-harness-guide](https://github.com/JingHao-Leon/deepseek-harness-guide)（13★，MIT，架构深读 + Cordis + 事件溯源 + 对比四家 SDK；**注意：内容为 2026-08-13 发布日快照，对应 0.1.0-rc**）
> ③ [0xsline/awesome-deepseek-harness](https://github.com/0xsline/awesome-deepseek-harness) + [awesome-dsh-plugin/awesome-dsh-plugin](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin)（26,228★，CC0，10,643 fork，523 open issues）
> 对照物：本机 Desktop DSH（`D:\deepseek\resources\app.asar\dsh`，`@deepseek-ai/dsh@0.2.2-rc.5`）+ Tomorrow 主仓十板块/四根口径。
> 版本口径提醒：**本地 0.2.2-rc.5 落后上游 master（`apps/cli/package.json` = 0.2.3-alpha.3）一个 alpha 周期**；guide 仓又是更早的 0.1.0-rc。本文引用官方 docs 处均为 **master**，本地实现结论单独标注「本机实测」。

---

## 0. 一句话总览

dsh 是唯一一个把 **harness 内核本身**做成插件系统的开源实现：`Cordis`（可逆注册 + 依赖驱动激活 + 五种事件分发）做骨架，`SessionEventMap`（append-only 事件日志）做唯一事实源，`capability seam`（Definition/Provider/Consumer 三段式）做能力替换，`profile/bundle/patch` 做声明式组合。它给我们的最大价值**不是判断内容，而是四根缺的那层"插座与账本"**：判断/分类/Feed/管理都能落成「事件 + 决策瀑布 + 投影」，从此可重放、不可翻案、可对账。

---

## 1. 整体设计

### 1.1 分层（master `docs/architecture.md`）

```
入口层   apps/cli / packages/boot     dsh CLI → boot() → root Context → 装载配置树
组合层   loader/include/hmr            cordis.yml / cordis.patch.yml → EntryTree → 逐行 import + 建 Fiber
框架层   vendor/cordis                  Context(Proxy) / Registry / Fiber / 5 种事件 / 服务解析
脊柱层   packages/core/*                ctx.sessions · ctx.systemPrompt · ctx.tools · ctx.agents · ctx.agentLoop
能力层   ~60 个 seam                     llm / shell / fs / web / subagent / compaction / skill / approval / sandbox ...
表面层   bundle/*                       dsh-base → +web-app / +headless / +sdk / +acp
```

关键论断（官方原文）：
- **"There is no privileged core to patch."** —— 模型适配器、工具注册表、session 日志、**agent loop 本身**全是插件，都能被配置替换。
- 扩展方式是**在旁边挂一个插件**，不是改内核；注册即副作用（effect），插件卸载时按逆序全部撤销。

### 1.2 组合栈（四层，层内行顺序无加载语义）

```
空条目列表
 ← bundle 的 cordis.patch.yml（按 profile 声明顺序；dsh-base 永远第一层）
 ← profile 的 cordis.patch.yml（$DSH_HOME/profiles/<name>/）
 ← home 级 cordis.patch.yml（$DSH_HOME/，优先级更高）
 ← --patch 命令行 overlay
```
- 每行 = 一个插件 entry：`id`（组合内唯一、补丁可寻址）、`name`（npm 包名/绝对路径）、`config`；`!!js` 可内嵌表达式。
- 补丁语义：`{id, config}` **整体替换**该行 config（不深合并，官方建议用 `disabled: true` 而不是删行防"悄悄复活"）；`{insert:[...]}` 追加。
- 激活由 `inject` 依赖驱动，**顺序只是给人看的分组**。
- **Preset** = 每会话组合：preset 行把工具/persona 整体挂到**该 agent 自己的 scope** 下（`isolate` 域），同进程不同会话可跑不同组合。
- 自审手段：`dsh --profile web --dump-config` 打印实际 boot 的完整树，"任何一行都能被你自己的 patch 替换"。

### 1.3 工程姿态（值得直接抄的三条）
1. **文档即代码**：每个包 README 强制含 `## Model Experience`（What the model sees / Token effect / KV Cache effect）与 `## Known Limitations`，由脚本校验；tool/config/module 目录从源码 AST 生成、CI 查新鲜度。
2. **运行时不变量**：每个包发布 `./invariant` 配套插件，在专属 fiber 里断言自己拥有的运行时关系（轮次编号、tool call/result 配对、审批审计配对）。
3. **fail-closed 默认**：审批无应答者→拒绝、沙箱无后端→报错、`ask` 无审批通道→拒绝、未知 session 事件类型→拒绝重建整个会话（除非信封标 `ignorable:true`）。

---

## 2. 核心抽象

### 2.1 Cordis（5 个概念，`docs/cordis-primer.md`）

| 概念 | 内容 |
|---|---|
| **Plugin** | 函数 `(ctx, cfg)` / 类 / 带 `apply(ctx,cfg)` 的对象；静态元数据 `inject`（依赖服务名，缺则 PENDING，齐了自动激活）、`Config`（schema 校验，fail loud）、`provide` |
| **Context** | 被 Proxy 包裹的服务仓库；`ctx.<key>` 按 key 解析服务，不 import 具体实现；`extend/isolate/intercept` 造原型继承子 context |
| **Service** | 占住 `ctx.tools`/`ctx.llm`/`ctx.sessions` 的基类；同名重复注册直接 throw（一能力一实现） |
| **Fiber** | `PENDING→LOADING→ACTIVE|FAILED→UNLOADING→DISPOSED`；`ctx.effect()`/`ctx.on()` 注册并返回 disposer，卸载按逆序撤销 |
| **Typed Events** | `Events` 接口 declaration merging 扩展事件名；五种分发模式是**公共契约**（JSDoc `@mode`，静态校验） |

分发模式（全部实测可用，文档表格原样）：

| 模式 | 等待 | 顺序 | 返回值 | 典型用途 |
|---|---|---|---|---|
| `emit` | 否 | 注册序 | 无 | 观察通知（`session/event`、`tools/result`） |
| `waterfall` | 否 | 注册序，around 中间件 | 有 | **拦截改写**（`agent/pre-step`、`agent/request`、`llm/stream`、`tools/*`） |
| `parallel` | 是 | 并发全部 | 无 | 落盘检查点（`session/flush`） |
| `serial` | 是 | 顺序 | 有 | 决策（`agent/turn-stopping`） |
| `bail` | 否 | 顺序直到有人 bail | 有 | 首个否决生效 |

`waterfall` 语义关键：listener 收 `(...args, next)`；**调 next 才委托下游，不调即短路**；"只注解/观察的 listener 必须委托，决策所有者才短路"——这条把「规则终审 vs 模型候选」写成了框架级纪律。

### 2.2 Capability Seam（三段式）

一个能力 = **Service Definition**（抽象类，含词汇与契约，必须是抽象类不是 interface，因为要有运行时实体）+ **Provider**（可替换实现，同 context 只允许一个）+ **Consumer**（通常是面向模型的工具）。
推论：**换 provider 不改工具 schema、不改模型可见行为**。反例对照：LangGraph 工具=图节点（provider 耦合在节点代码）、OpenAI Agents SDK tool=带 execute 的对象。
最佳例证：`ctx.fs` + `ctx.subprocess` 两个 seam 换成 E2B 云沙箱后，Bash/PTY/LSP/子 agent 全部跟着搬到远端，零 fork。

---

## 3. 关键数据流：一次请求从出生到落盘

词表：**step** = 一次模型请求 + 它引发的工具执行；**turn** = 一次唤醒引发的 0..N 个 step（`turn/start`…`turn/end` 括号）；**round** = 更外层策略迭代（goal round）。

```
turn/start                                  ← durable session event
  认领输入：inbox 双列表（next-turn 一条 + 全部 next-step）+ steer/inject 语义
  快照 modelSelection + ToolStep；组装 prompt sections + tool schemas
  → agent/pre-step（waterfall）               ← 插件可 accept / rewrite / reject 本轮输入
  step/start                                  ← durable
  user/message*（每条进入的注入/提示）         ← durable
  deriveMessages()：从日志投影出模型历史
  agent/request（waterfall）→ llm/stream（waterfall）
      → assistant/chunk*（每个原始分片落日志）→ assistant/message + 精确 timed stream
  tool/call*（**先落日志再执行**）
      → tools/pre-execute（waterfall：allow / deny / ask）
      → tools/execute（环绕：超时、重试）
      → tools/post-execute（可改写/替换结果）
      → tool/result*（落日志）
  step/end
  工具还欠一次请求 or 有 next-step 输入 → 下一个 step
  → agent/turn-stopping（serial，最后一次 steer 机会）
turn/end
```

四个精妙点：
1. **Inbox 三档投递**：`followup` 排下一整轮 / `steer` 注入最近 step 边界（运行中引导是一等公民）/ `inject` 只注入上下文不唤醒。没有第二套消息通道。
2. **并行调度、顺序落盘**：分发可并行（`maxParallelToolCalls` 默认 10；本机 patch 调到 15），但 `tool/call`/`tool/result` 严格按模型输出顺序提交；abort 时已启动排空、未启动补写合成错误结果——**回放永不留下无结果悬空调用**。
3. **崩溃恢复不截断**：发现开着 `turn/start` 无 `turn/end`，追加合成 `turn/end{reason:'interrupted'}` 配平，保留崩溃前全部已持久工作。
4. **请求可逐字节重建**：`request/header` 把请求信封（call config + 组装的 tool schemas；system prompt 走 surface 节点）记入日志，replay 重现同一请求。

---

## 4. 事件与插件机制

### 4.1 三个事件域 + 两个投影面

| 域 | 事件 | 用途 |
|---|---|---|
| **Session events** | `SessionEventMap`：`turn/start·end`、`step/start·end`、`system/message`、`developer/message`、`user/message`、`assistant/message`、`assistant/attempt`、`tool/call`、`tool/result`、`request/header`、`request/context`、`session/end-seed`（master 共 **14** 类，merge-extensible） | 必须活过 reload 的事实；广播走 `session/event`（emit，commit 后 fire-and-forget） |
| **Agent events** | `agent/*`：inbox、step、status、request、validation、continuation、turn-stopping、pre-step、assistant-stream | 观察/拦截进行中的活 Agent，例如流式 UI 只消费 `agent/assistant-stream` |
| **Capability events** | `fs/*`、`tools/*`、`telemetry/*` | 把策略与适配器挂到 seam 上，不进 loop 代码 |

两个投影面：
- **模型可见面（surface）**：只有 `SurfaceEventType` 五种（`system/message`、`developer/message`、`user/message`、`assistant/message`、`tool/result`）能进模型历史，每条必须声明 `surfaceOp`（`'append'` 或 `{op:'replace', startSeq, endSeq}`）。
- **人可见面（transcript）**：读日志的 append-origin 事件——**正好因为 surface 会遮蔽被替换的区间**。

### 4.2 十二个扩展点 ↔ 落点（`Where new behavior goes` 表节选）

| 想加什么 | 挂哪里 |
|---|---|
| 模型供应商 | `ctx.llm` 注册 adapter |
| 模型可见能力 | `ctx.tools` 注册；schema 自动进 prompt 装配 |
| 给单个会话不同能力集 | 组一个 agent preset（其中服务行要 `isolate` 域） |
| 拦截一次请求/工具/轮次 | 对应 `agent/*`、`tools/*` 事件；`agent/turn-stopping` 可停轮 |
| 加持久会话状态 | 扩 `SessionEventMap`，从日志渲染+回放 |
| 存会话到新后端 | 实现 `SessionPersistence`（create/open/stat/list/export） |
| 把注册限定到某个 agent | 用该 agent 的 `agent.ctx` |
| 由模型现写代码挂插件 | `cordis_inspect/define/run/stop/undefine`（官方自指 demo；边界：只在进程内存、不写文件、"沙箱只约束诚实代码，不是安全边界"） |

---

## 5. 记忆与会话（事件溯源 —— 与我们 eventJournal 直接相关）

### 5.1 铁律

> **日志是唯一事实源；模型消息历史是 `deriveMessages()` 的投影，从不单独存储。**
> **Model-visible ⟺ Logged**：任何进入模型请求的内容都必须能从日志重建；新增 model-visible 输入 ⇒ 必须新增 session 事件（有运行时 invariant 断言）。

连带能力：resume / fork / transcript / 遥测 / 调试 / 崩溃恢复全部从**同一条**事件流派生。

### 5.2 Compaction：不重写历史，只遮蔽

Claude Code 重写历史、LangGraph 直接改 state；dsh 追加 `compaction/start → compaction/summary + 一条带 replace 的摘要消息 → compaction/end`，**旧事件仍在日志里**（人看 transcript 见原文，模型读 surface 见摘要），连"生成摘要这次 LLM 调用"的原始输出也落日志。
配套三件：`ctx.tokenMeter`（按 surface 节点计价，压力判断数据源）、确定性剪枝（`tool-result-pruner` head/middle/tail）、`ctx.spillStore`（超大工具输出外置成私有文件 + 首尾预览，模型按需 `read/grep` 取回）。
触发：自动（每步 `agent/pre-step` 压力检查 → 确定性剪枝优先 → 溢出报错后压缩重试同一请求）+ 手动 `/compact`（可指定范围，保持 tool call/result 配对不被拆散）。

### 5.3 持久化与格式迁移

- seam `ctx.sessionPersistence`；provider：**JSONL**（每会话一个 append-only 日志，checksum + Zstandard 帧，原子写/崩溃安全）与 **SQLite**（每事件一行）。
- **格式版本 = 生成的文件名**：`session.jsonl[.zstd]` = v0；`session.vN.jsonl[.zstd]` = v1+；已提交的 generation 文件**永不改名/替换/删除**；读旧版本要么现场解码组合迁移链，要么写的时候**并排发布**一个新的最终版本 successor。
- 迁移是**逐级包**：v0→v1、v1→v2（assistant stream）、v2→v3（streaming system prompt + canonical envelope + PTC）、v3→v4（tool-role + delivery validation）。
- 投影 seam `ctx.sessionProjections`：注册 unit 折叠已提交事件，carrier 用 `snapshot()` 读；`dsh-session-projection-cache` 落 durable checkpoint；`session-query-sqlite` 提供 FTS5 检索；`session-checkpoint-policy` 在**模型请求前与工具副作用前**做语义 durability checkpoint。
- fork：`fork(source, boundary)` 复制精确前缀 + 给开着的尾巴补合成 closers；`session/end-seed {inherited:true}` 标记"种子历史 vs 活工作"。

### 5.4 本地实测（本机）

- `$DSH_HOME/sessions/<workspace-slug>/<sessionId>/session.v4.jsonl.zstd`，本机最新一条 **260,296 bytes**（zstd 帧、二进制不可直接看）。
- 本机装了 `dsh-session-format-v0-to-v1` … `v3-to-v4` 四个迁移包 → **本地是 V4**（guide 讲的 `SESSION_FORMAT_VERSION=0` 已过时两代）。
- **直接可复用点**：today 的"事件流/审计/回放"不必另造格式——按 dsh 的 `turn/step/tool` 事件粒度落 JSONL 就能借用它的回放语义（`deriveMessages` 思路、surface 遮蔽、fork by prefix）。

---

## 6. 工具执行

### 6.1 定义与作用域

`defineTool({name, description, parameters, output:{schema, render}, execute, presentCall?, presentResult?, timeoutMs?, parallelSafe?})`：
- 参数在 `execute` 前校验，非法 → **普通错误结果**（不终止 turn）；
- `output.schema` 是单一规范 JSON 值，`render` 产出模型可见文本；
- 统一 schema DSL：string/number/integer/boolean/null/array/object/author-only `json`/exact-one `oneOf`，16 层容器内保型。
- **条件工具**：`register(def, {when})` 每个 step 求值一次（入参 `{agent, modelSelection, signal}`）；false 则从 description / PTC 绑定 / 执行三处同时消失；条件抛错 = `TOOL_ACTIVATION_FAILED`（不是"不可用"）。
- **按 agent 收窄**：`ctx.tools.restrict(filter)` 后掩码交集，作用域注册不受影响，dispose 即解除。
- 持久化目录/执行范围另有 `ctx.workspace`、`working-directory`、`sandbox-policy`。

### 6.2 五段管线（顺序固定）

```
tools/pre-execute（可扩展 waterfall：allow / deny / ask）
  → ctx.tools.guard(guard)（单调同步 guard：返回 reason 即拒，后来者无法翻案）
  → tools/execute（around：超时、重试）
  → tools/post-execute（检视/替换结果、附上下文）
  → definition.finalizeContent（最终内容变换）
  → tools/result（只观察）
```
- 只有 `tools/execute` 视图可以替换必填 `signal`，registry 在 body 前重新熔接调用方 signal。
- **呈现与执行分离**（重要）：客户端卡片由 `tool.call.toolview` + 原始参数/结果/失败态/持久 meta 派生；`presentCall/presentResult` 只给 Host-local 消费者，是**纯函数**（流式与回放都会调）——保证"卡片可重放"。

---

## 7. 多 agent / 子 agent 协作（Team）

### 7.1 subagent seam（一个接口，六个后端）

`ctx.subagents` provider：`spawn-in-process`、`fork-in-process`、`acp`、`dsh-sdk`、`codex`、`claude-code`（**dsh 可以把 Claude Code / Codex CLI 当子 agent 派活**）。本地 profile 就装了 `dsh-subagent-codex` 与 `dsh-subagent-claude-code`。

| 机制 | 事实 |
|---|---|
| 准入 | `maxDepth` 默认 1（0=禁委派，1=只准直接子）；`maxActiveSubagents` 默认 8；超限 → `ACTIVATION_LIMIT_REACHED`，**不排队**（父等子不能等自己占的槽） |
| 命名 | 子名 1–32 小写字母/数字/连字符、字母开头、不可叫 `lead`；省略取 `agent-N`；全名 = 从根出发的 `/` 路径（`reviewer/checker`）；重名 `DUPLICATE_AGENT_NAME` 且**绝不替换** |
| 上下文 | 每 child 可带 `cwd`（继承父当前目录与权限根，之后独立于父变更）；**spawn 可指定独立 agentPreset**（fork/外部后端不行）；冷恢复保留历史 persona 与工具限制 |
| 消息 | `send_message()` 由 root 或常驻 continuable 成员发给同树任何 continuable 成员；目标在下一 step 收 Steer 或起 idle turn；**只有冷目标才恢复**，创建祖先保持离线，消息保留真实 sender |
| 中断 | 需要祖先授权；浏览器 prompt/用户中断只寻址该 child Session，Gateway 先查该 Session 的动作再落副作用（父/全局授权不隐含子授权） |
| 发现 | `listDescendants()` 递归读 parent-owned `subagentCatalog` 投影，按目录序、每会话只读一次、跳过外部叶子、报告不可读分支（**不激活 Agent**） |
| 失败显式化 | `CONTINUATION_UNAVAILABLE`/`UNAUTHORIZED`/`PROVIDER_CHANGED`/`UNSUPPORTED_CAPABILITY`；`drainDescendants([root])` 才停全树 |
| 完成通知 | tool 立即返回 child 名；后台 activation 落定后父收 completion notice（`delivery:'parent'`；workflow 用 `delivery:'caller'` 自行 await） |

### 7.2 Agent Teams（`dsh-agent-team`，官方 "Team"）

- **身份**：`TeamId` = root `SessionId`；`TeamTaskId` = `task-<n>`。
- **共享任务 DAG**：每次变更存**完整快照**、`revision` 是 CAS 值每次 +1；`blockedBy` 必须指向未删除任务且保无环；`writeScopes` 是**归一化的建议性路径前缀，不是锁**；`deleted` 是保留的 tombstone（删了也留着）。
- **状态机**：`pending`（未开始或已释放）/`in_progress`（必有 owner）/`completed`（满足阻塞）。
- **投影**：root Session 通过 `SessionProjectionMap.agentTeam` 发布非删除任务视图；`failure` 报"第一条被持久化拒绝的 Team 记录"，之后任务停在最后有效状态（**故障不假装成功**）。
- **Replay**：投影按 `TeamId` 重放任务记录 + 自身 mode 选择；subagent discovery 才是当前树成员真相，历史 roster 不授权。
- **语义纪律**：**任务变更不会结束 inbox 等待、不会加 inbox 消息、不会唤醒 idle agent** —— 需要对方动作时必须显式 `send_message`。
- 开关：root Session 的 `agentTeam.enabled`，默认 false，`team/mode` 记显式选择；只有 root 能 `setEnabled`，descendants 共享。

> **本机实证**：本次调研的 4 个 arch-distill 子 agent 就是跑在 `dsh-agent-team + dsh-tool-agent-team` 上（共享任务板 + `list_agents` + `send_message`），说明这套机制在生产路径可用。

---

## 8. preset / 工具 / skill 定义机制

- **Preset（每会话能力组合）**：`dsh-agent-preset` 就是一串普通 Cordis YAML 子插件行（`{id, plugins:[...], name, description, order}`），由 `agent-preset-registry` 持有 revision；**定义急切加载、编辑只影响此后新建的 Agent**（现存 Agent 组合稳定 → 保 KV cache）。子行里的服务需要 `isolate` 域。内置 standard / minimal / code / cordis（Creator）四个；本地 patch 默认 `standard`、`selectedDefault: cordis`。
- **Persona**：`dsh-persona` 作为 `deployment:persona` prompt 段落（order=0）。
- **System prompt 装配**：段落按 `order` 排序：**-100 = harness 身份，0 = persona，50 = plan mode 策略，100–199 = 工具指引**；scoped 段落/变量遮蔽同名全局；**每步重新组装**（工具/提示词热更新即时生效）；易变运行时状态走独立 "runtime context 快照" 通道（user-role 追加），保持 system prompt 稳定以命中 provider prompt cache。
- **Skill**：`ctx.skills` 是 provider 注册表（本地目录 / 插件内嵌 `register()` / 远端 registry 同级）；**兼容 Claude Code SKILL.md 格式**（连 `disable-model-invocation`/`user-invocable` frontmatter 键都同名）；渐进式披露 = 先注入只含 name+description 的目录，模型用 `skill({name})` 工具按需加载正文；**调用策略矩阵** `{modelInvocable, userInvocable}` 四种组合决定"哪些面能看见/能加载"；同名冲突按 provider 层解析，坏 provider 被跳过并报"观测不完整"（区分"失败"与"确认不存在"）。
- **AGENTS.md / CLAUDE.md**：`dsh-agent-instructions` 是 workspace 上下文 loader。
- **MCP**：只做 client、只桥 tools，工具名 `mcp__<server>__<tool>`（与 Claude Code 一致），断线指数退避重连，配置热编辑时**工具名逐字节稳定**（保 KV cache 前缀）。
- **Hooks 桥**：`dsh-hooks-claude-code` 支持 7 个事件、`dsh-hooks-codex` 5 个，把你已有的 hooks.json 映射到 dsh 事件扩展点（官方态度：原生插件更强，桥只是兼容路径）。

---

## 9. 对比其他 SDK：定位差异

| | 核心抽象 | loop 归属 | 组合发生在 | 状态模型 |
|---|---|---|---|---|
| **LangGraph** | 有向图（StateGraph：节点+边+共享状态） | **你**（图是开发者画的） | 编译期（拓扑固定） | checkpointer 状态快照 |
| **OpenAI Agents SDK** | Agent + Handoff + Guardrails | SDK 的 `Runner` | 对象组合（agent 持有 tools/handoffs） | 内存 Session 列表 |
| **Claude Agent SDK** | Claude Code 抽出的成品 loop | 产品方固定 | 外挂（MCP/skills/hooks） | CLI 内部 |
| **Google ADK** | Agent + Runner + 层级委派；MCP+A2A | Runner 驱动 | 代码组装 | Session 持久化 |
| **dsh** | 插件内核（Cordis）+ 事件溯源日志 | **loop 本身是可替换插件** | **运行时**（可逆注册 + 热重载 + 每会话 preset） | append-only 事件日志 + surface 投影 |

一句话：LangGraph 是**图**、OpenAI Agents SDK 是 **handoff**、Claude Agent SDK 是**产品抽出的 loop**、dsh 是**插件内核**。
三条硬差异（对我们最有用）：
1. **可观测/可回放性** dsh 最激进（每请求可逐字节重建、崩溃合成配平、compaction 只遮蔽不删）。
2. **工具与能力解耦**（Consumer/Provider 分离 + 五段管线 + 单调 guard）是别家没有的。
3. **代价**：Developer Preview、API 破坏性变更、Cordis 学习曲线陡、生态实现大量缺失（"接口存在，实现大多还不存在"）。

---

## 10. 生态清单蒸馏（③）

安装方式：`dsh plugin --profile web add "github:owner/repo#ref"`（转发给 pnpm；**只有声明 `dsh.bundle.patch` 的包才成为 profile 层**）；发现靠 GitHub `dsh-plugin` topic + Site/Settings→Plugins。

**与 today 四根直接同构的插件（最有参考价值）**：

| 插件 | 同构点 |
|---|---|
| `dsh-jev-plugin`（Opt-in 决策层） | **判断根**：skill/文件选择、任务监督、工具输出过滤、审批辅助、录制阶段导航；默认关 |
| `dsh-equip-engine` | **分类根**：任务驱动的插件装备引擎——双路检索（策展规则 + LLM 语义）、组合打分（协同/冲突/成本/信任）、冲突检测、装命令导出 |
| `dsh-agent-body` | **分类/管理**：插件自声明能力、命令直达 owner 插件（**不走模型调用**）、tool schema 按需加载、空闲时把 run history 压成长期记忆、重试前先分类失败 |
| `dsh-todo-guard` / `dsh-task-supervisor` / `dsh-plans` | **管理根**：三态完成校验（有证据=verified / 假证据=blocked / 无证据=unverified）、计划覆盖复核、DAG 进度、评审/批判子 agent 轮次 |
| `plugin-team-board` / `NanmiCoder/dsh-agent-teams` / `dsh-team-rooms` | **⑧协作**：共享任务板（create/claim/transition/query）、队长式持久团队、跨会话团队房间 |
| `dsh-proactive` / `dsh-cron-schedule` / `dsh-deep-research` | **⑦Feed/主动**：长任务结束后**唤醒已结束的 turn**、模型自排 wake-up（once/interval/cron+jitter，带静默时段与日预算）；定时新会话 |
| `dsh-continue` / `dsh-auto-continue` | **管理/可靠性**：按失败类型（限流/配额/鉴权/上下文溢出/孤儿崩溃）排**有序规则表**→退避重试/换模型/压缩后恢复/止损通知 |
| `dsh-context` / `dsh-context-doctor` / `context-vista` | **⑤上下文**：上下文构成可视化、AGENTS.md/skill 目录/tool schema 的 token 成本、重复冲突检测 |
| `dsh-session-explorer` / `dsh-trajectory-debug` / `dsh-event-auditor` | **①事件层**：FTS5 trigram 全文检索、确定性回放/断点/改后重跑/fork 对比、事件流审计面板 |

清单规模：awesome-dsh-plugin 主仓 26,228★ / 10,643 fork / 523 open issues；0xsline 清单覆盖 20+ 分类、数百条（Core&Bundles、Agents&Orchestration、Context&Search、Memory&Knowledge、Dashboards&Session UX、Security&Governance、Office&Documents、Notifications&Channels…）。**结论：生态已足够密，四根要的"轮子"基本都有现成实现可读，不必从零设计。**

---

## 11. 本地 DSH 自检：与开源版的差异 / 可复用点

### 11.1 身份（本机实测）

| 项 | 值 | 证据 |
|---|---|---|
| CLI 版本 | `@deepseek-ai/dsh@0.2.2-rc.5` | asar 内 `node_modules/@deepseek-ai/dsh/package.json`；`desktop-runtime.json.release` |
| 上游 master | `0.2.3-alpha.3` | `apps/cli/package.json`@master |
| 运行时 | node 24.21.0 / pnpm 11.28.5 / hostProtocolVersion 4 / win32-x64 | `desktop-runtime.json` |
| 包规模 | `node_modules/@deepseek-ai/` 下 **338 个包**，均带 `src/` + `README.md` | 本机 readdir 计数 |
| **docs 目录** | **本地无 `docs/`**（打包裁剪）→ 查文档只能读包内 README + `dsh-doc` skill 的 references | asar 根目录仅 `desktop-runtime.json`/`node_modules`/`package.json` |
| profile | `$DSH_HOME = C:\Users\Administrator\.dsh`，profiles：`desktop`（在用）/`web`/`headless` | 目录列举 |

### 11.2 本地相对上游的**缺件**（master 已出现、本地 0.2.2-rc.5 未装；⚠ 部分为 devDeps，是否随包发布**待核**）

`dsh-session-persistence-sqlite`、`dsh-timeline`（`timeline/*` 事件族）、`dsh-webhook` + `dsh-webhook-github`（外部 webhook 起会话）、`dsh-hooks-codex` / `dsh-hooks-claude-code`（hooks 桥）、`dsh-read-aloud-bundle`、`dsh-cua-mcp`、`dsh-client-ui-connectors`、`dsh-office-frame-forwarding-bundle`。
👉 影响：① 本地只有 JSONL 持久化（无 SQLite 后端）；② 无 Timeline 规划面；③ 无"外部事件驱动起会话"；④ 无 Claude Code/Codex hooks 资产复用桥。

### 11.3 本地**定制**（不是开源默认，全部是我们自己的工程资产）

| 位置 | 定制 |
|---|---|
| `profiles/desktop/package.json` → `dsh.profile.bundles` | 官方 base/web-app/plugin-market/voice-input/auto-review + **自写** `@local/sidebar-info`、`@local/git-review-mcp`、`@local/playwright-mcp`、`@local/github-mcp` + `dsh-subagent-codex` |
| 同名 package.json dependencies | `dsh-subagent-claude-code@0.2.2-rc.1`（**与主包 0.2.2-rc.5 跨版本混装**，潜在风险点） |
| `$DSH_HOME/cordis.patch.yml`（home 层） | `insert` 两个 MCP server：`rea`（自研逆向 MCP，带 GHIDRA/JDK/JADX/APKTOOL/Chrome 环境与 450s 超时）、`mitmproxy`（120s） |
| `profiles/desktop/cordis.patch.yml` | `agent-loop.maxParallelToolCalls: 15`（默认 10）；`agent-preset-registry.default: standard`、`selectedDefault: cordis`；`ui-theme.preference: dark`；`llm-pi-ai` 接**中转网关** `zhongkey.com/v1`（`ZKDEEPSEEK_API_KEY`，模型 v4-flash/v4-pro/v4.1-flash，含 reasoningEfforts）；`llm-deepseek` 换 `api-key` 变体并自定义 2 个模型（`deepseek-flash`/`deepseek-v4-pro`，`contextWindow: 1048576`，`systemPromptUpdate: in-history`，`toolUpdate: addition-only`） |
| 自写 bundle 形态 | `@local/sidebar-info`：`dsh.bundle.patch` + `dsh.client{platform:'web', immediately:true}` + `exports ./client` + `locale/*.json` + `icon.svg`；MCP bundle 只声明 `dsh.bundle.patch` 指向 `cordis.patch.yml` |

👉 **可复用点**：我们已经**跑通了「自写 bundle（Host + Client 双半）→ 挂进 profile → 生效」的完整链路**，且有 4 个自写插件在产线用。today 若要把判断/Feed 面板做进 DSH 生态形态，不需要重新验证可行性；需要验证的是"业务数据怎么落在 Session 日志旁"。

### 11.4 本地会话存储（可复用）

`$DSH_HOME/sessions/<workspace-slug>/<sessionId>/session.v4.jsonl.zstd`（本机最新 260,296 bytes）。
→ **可以直接解析这些文件做事件流审计/回放**（zstd 解压后逐行 JSON；事件粒度 turn/step/tool），不必等 SQLite 后端。这是 today「①采集与事件层」最便宜的对照样本。

---

## 12. 对照 today 十板块：能补哪根 / 不能补哪根

先固定口径（来自主仓 `TOMORROW-ARCHITECTURE.md` 与既有 board 验收报告）：
十板块 = ①采集与事件层 ②判断层 ③分类与意图路由 ④生成与产物交付 ⑤存储、记忆、画像 ⑥管理、偏好、反馈 ⑦Feed/批次/简报 ⑧横向·任务与工具执行 ⑨主动服务与语音 ⑩身份/计费/运维。
**四根 = ②判断 / ③分类 / ⑦Feed / ⑥管理**（本轮要补的）。

### 12.1 总表

| 板块 | 能补吗 | dsh 的可搬机制 | 补的是什么 / 不补什么 |
|---|---|---|---|
| ① 采集与事件层 | **能（大补）** | SessionEventMap 粒度（turn/step/tool/request）、`Model-visible⟺Logged`、崩溃合成配平、generation 文件永不改名、逐级迁移包、surface vs transcript 双投影 | 补**事件账本的纪律与格式**；不补采集源（聊天/日程/邮件接入仍是我们的活） |
| ② 判断层 | **能（大补，但只补插座）** | `agent/pre-step`（accept/rewrite/reject）、`tools/pre-execute`（allow/deny/ask）、`ctx.tools.guard` **单调否决**、approval **fail-closed**、`auto-review` 的**风险分级判断单元**（low/medium/high + ambiguous→deny + exact target/scope + user-instruction 溯源）、waterfall **短路所有权**（规则终审 vs 模型候选） | 补：判断**可回放、不可翻案、模型只出候选**的骨架；**不补**六缺件/四声音/因果链/关系代价的领域语义（那是我们的护城河） |
| ③ 分类与意图路由 | **能（中补）** | 条件注册 `register(def,{when})` 每 step 求值（上下文→可见能力集）、`restrict` 掩码交集、skill 调用策略矩阵（model×user 四态）、scope/isolate 决议域、`bundle must be unique & first-wins` | 补：**表驱动 + 作用域化 + 可重放**的分类；不补意图识别本身（dsh 也没有意图分类器，guide 明说"聊天不自动路由"） |
| ④ 生成与产物交付 | 不能（间接） | `dsh-tool-present`/deliverable 卡片、`output.schema + render` 纯函数呈现 | 产物生成链路是我们的；只借"呈现即纯函数、卡片可重放" |
| ⑤ 存储、记忆、画像 | 部分 | 会话日志 + projection cache + session-query FTS5 + spill + compaction；**没有**长期用户画像/记忆产品 | 补"会话内记忆的可重放"；**不补画像**（DSH 无画像生产者，官方也没有 memory 产品） |
| ⑥ 管理、偏好、反馈 | **能（大补）** | `plugin_manager` 的**差量原则**（只记录与 bundle 的偏离，撤销=删覆盖行）+ CAS revision + 安装失败自动回滚 package.json/lockfile；settings/credentials 热更新、**凭据每操作重解析**；permission presets；feedback 落 Session 日志（`message-feedback`）+ export | 补：**改声明式组合 + 只记差量 + 可撤销 + 事件化反馈**；不补账号体系/多租户 |
| ⑦ Feed/批次/简报 | **能（中补）** | **Feed = 日志投影**（`sessionProjections` + carrier `snapshot()`）、action cards（proposal tool + card state + user action + status notice）、**inbox 三档投递**（followup/steer/inject）、completion notice、durable reminder（schedule 投递到现有或新 session） | 补：Feed 与判断**同源**（一份事件两种投影，四堆可重放可对账）+ 投递语义分层；**不补**排序/摘要生成质量 |
| ⑧ 任务与工具执行 | 能（中） | 五段工具管线、并行调度顺序落盘、abort 合成结果、Team 任务 DAG（CAS + blockedBy 无环 + writeScopes 是建议不是锁 + tombstone） | 补：执行与上报的**一致性纪律**；我们的"直建任务无执行器"问题 dsh 也治不了（它假设有 executor） |
| ⑨ 主动服务与语音 | 部分 | `dsh-schedule`（Host 级 durable reminder，投递到现有/新 session）、`dsh-experimental-speech-to-text`（本地 SenseVoice ONNX）、voice input 插件；**无推送通道** | 补"到点触发→新会话"的机制；**不补**推送/日历真机（today 的 ⑨ 缺口仍要靠 App/推送做） |
| ⑩ 身份/计费/运维 | **不能** | 仅 `api-remote-access`（peer 级访问控制）、product-telemetry-otel；**无账号/租户/计费** | Desktop 是单用户本地应用；today 的 authn/billing/release 三件**必须自己扛** |

### 12.2 四根的具体补法（按性价比排序）

**P0 · ②判断根：把"判断"从函数改成"决策事件 + 瀑布"**
- 每次判断落一条 durable 事件：`{ 输入快照, 规则版本, 命中规则, 决策, 理由 }`，决策用**封闭联合**（对照 dsh `allow/deny/ask` + `AUTO_REVIEW_DENIED/FAILED` 的机器码习惯）。
- 引入**单调 guard**：一旦某规则判 `drop/red-line`，后续（含模型）不能翻案——正好对应 today 现有"确认门禁"的不可绕过性。
- 模型输出只能是 **candidate 事件**（等于 dsh 的 tool-call args），规则终审；dsh 的参数校验失败→普通错误结果，不终止流程，这个语义 today 应抄。
- 复用点：本机已装 `dsh-experimental-auto-review`（desktop profile bundles 里有），它就是一个**线上可跑的"判断单元"参考实现**（风险分级 + 歧义即拒 + 精确 target/scope + 用户指令溯源），可直接读源码对照。

**P1 · ⑦Feed 根：Feed 改为"判断事件的投影"，不另建表**
- 四堆 / 批次 / 简报 = 对判断事件 + disposition 事件的 projection；`now/reform/later/drop` 视为 surface 层的 `append/replace` 语义（改形态=replace，延后=append 新 disposition 遮蔽旧的）。
- 投递分三档（抄 inbox）：**立即推（feed 卡）/ 下一步 / 下一轮**；"仅注入不唤醒"（inject）用于简报预热。
- 收益：Feed 与判断同源 → 复盘时能回答"这张卡为什么进 Feed"，today 目前答不出（board⑦ 的 4/5 属实就卡在这）。

**P2 · ③分类根：分类结果即作用域**
- 用"表 + 作用域"替代散落 if/else：分类产出 `{domain, visibleCapabilities[], policyMask}`，当作该轮的作用域；不可见的能力在**描述/绑定/执行三处同时消失**（抄 `when` 条件注册的三处一致）。
- 同会话不同轮可有不同可见集，且分类结果随事件落盘 → 重放时同一分类结果可复现。

**P3 · ⑥管理根：差量式配置 + 事件化反馈**
- 管理操作 = 写"覆盖行"而非写"全量状态"；撤销 = 删覆盖行；安装失败自动回滚（package.json/lockfile 双回滚）。
- 偏好走 settings namespace（热生效、每操作重解析凭据）；反馈走 durable event（可导出、可对账），别散在日志文本里。

### 12.3 明确**不能**照搬的三件事
1. **判断内容**：dsh 没有任何"人/一天/关系代价"的领域模型。六缺件、四声音、因果链是今天的资产，dsh 只能给壳。
2. **确认门禁**：dsh 的 approval 只针对**工具动作**（一次性、fail-closed），不是"草案→版本化→用户确认→冻结对象"的生命周期。today 的确认门禁不能换成 approval 语义。
3. **账号/计费/运维**：Desktop 单用户本地应用，无 authn/billing/tenant。"照搬 dsh 架构"在这根上等于零收益。

---

## 13. 风险与纪律（如果要动本地 DSH）

1. **版本锁定**：本地 rc.5，上游 alpha.3，官方明示"THERE WILL BE COMPATIBILITY-BREAKING CHANGES"。**不要为了对齐上游而升级**；只在补丁级加 bundle，靠 `cordis.patch.yml` 可回滚。
2. **跨版本混装**：`dsh-subagent-claude-code@0.2.2-rc.1` 与主包 rc.5 不同版本，属已知风险点（待核其 peer 约束）。
3. **插件即宿主代码**：`plugin_manager` 安装的包在进程内执行、在工作区沙箱外；任何新 bundle 引入前应读其 `cordis.patch.yml` 与 exports。
4. **不要卸载既有定制**：我们 4 个自写 bundle + 2 个 MCP server 是产线依赖（agent 工具面就靠它们）。
5. **只读边界**：本轮未改任何本地代码/profile/session 文件；本报告唯一写入 = 本文件。

---

## 14. 引用与未覆盖

**引用**：官方 [README](https://github.com/deepseek-ai/deepseek-harness/blob/master/README.md)、[docs/architecture.md](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/architecture.md)、[docs/cordis-primer.md](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/cordis-primer.md)、[docs/subsystems/session.md](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/subsystems/session.md)、[docs/subsystems/agent-team.md](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/subsystems/agent-team.md)、[apps/cli/package.json](https://github.com/deepseek-ai/deepseek-harness/blob/master/apps/cli/package.json)；指南 [deepseek-harness-guide](https://github.com/JingHao-Leon/deepseek-harness-guide)；生态 [awesome-deepseek-harness](https://github.com/0xsline/awesome-deepseek-harness)、[awesome-dsh-plugin](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin)；Cordis 论文 *A Programming Paradigm for Spatiotemporal Composability*（arXiv 2608.25512）；本机 `D:\deepseek\resources\app.asar\dsh` 与 `C:\Users\Administrator\.dsh`。

**本轮未覆盖（不要当成"没问题"）**：
- 未读 `docs/subsystems/tools.md`、`core.md`、`compaction.md`、`persistence.md`、`capability-seams.md` 全文（只读了 architecture/session/agent-team + 本机包 README 摘要）。
- 未读 `docs/cookbook/extension-cookbook.md` 的完整 feature→扩展点表（官方"无行改 loop"的可检验清单）。
- 未验证 master 与本地之间**全部**包级行为差异（只比对了 CLI manifest 依赖清单与版本号）。
- 未实测本地 Web UI 的 Agent Teams 面板、Auto review 权限档、plugin_manager 面板（只做了文件级只读检查）。
- 未解析 `session.v4.jsonl.zstd` 的具体事件分布（zstd 未解压，仅确认文件名与大小）。
- 未覆盖今日 ten-board 的 ④/⑤/⑨/⑩ 与 dsh 的细粒度交互（本报告对四根以外的映射只给了"能/不能"级结论）。

## ⚠️ 交叉验证修正（2026-12-05，独立核验 11 条：8 属实/2 夸大/1 错误）

| # | 原断言 | 修正 |
|---|---|---|
| 9 | guide"已过时**两代**" | ❌ **错误**：guide 的 SESSION_FORMAT_VERSION=v0 与本机 v4 相差 **4 个格式代**（4 个迁移包，本机实测）——"两代"低估一半，迁移/回滚成本应重估 |
| 10 | 分发模式表"文档原样" | ⚠️ **夸大**：官方表仅 4 列（Mode/Awaited/Dispatch Order/Has Return Value?），**"典型用途"列是自撰** |
| 11 | "Cordis 五概念出自 cordis-primer.md" | ⚠️ **来源错位**：官方 primer 标题为 "Cordis In Five Ideas"，五条是 plugin-implements-Service 等；报告表的 Plugin/Context/Service/Fiber/Typed Events 出自 **guide** |
| 补 | agent/request | ⚠️ **时效**：master 已将该 hook 标 deprecated（报告未提） |

**核验结论**：机制命名（五分发模式/可逆注册/inject）均为官方一手概念逐字成立；错误仅在"代差"数字口径，不影响"能补哪根"结论。
