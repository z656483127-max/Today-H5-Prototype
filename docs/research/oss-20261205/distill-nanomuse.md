# nanoMuse 机制蒸馏报告（调研线：nanomuse）

> 调研对象：[nano-muse/nanoMuse](https://github.com/nano-muse/nanoMuse)（GPL-3.0，Meta Muse 的开源复刻；Android/iOS/桌面/浏览器四端 + 自托管 relay，v1.0.10，论文 arXiv:2610.08699）
> 调研方式：只读 web_fetch GitHub 源码/文档（README、docs/sentinel.md、docs/hub.md、docs/cloud.md、docs/architecture.md、docs/android.md、nanomuse/memory/{store,consolidate}.py、nanomuse/prompts.py、nanomuse/schema.py、nanomuse/goals/store.py 等），未改任何本地代码。
> 日期：2026-12-05 · 用途：对照 Tomorrow 七刀（①采集②判断③分类④生成⑤存储⑥管理⑦呈现）提取可复用机制。

---

## 1. 总体架构（一句话 + 图）

**每个设备跑自己的 agent 实例，relay 只做身份与路由，不做执行。**

```
phone(APK 内 Alpine+proot+shell+browser) ─┐
computer(nanoMuse Desktop / nanomuse serve) ├─► nanoMuse Cloud relay（Python+SQLite，单进程）
browser(web console，无手) ───────────────┘      /v1/hub WebSocket：只转发帧，不看内容
```

- **一回合循环**（docs/architecture.md）：`MuseAgent.run()` 每回合组装一次 system prompt（名字/语言规则/相关记忆/活跃目标）→ 调模型 → 每个工具调用必须过 `Sentinel.guard()` →（需审批则弹卡）→ 执行 → 结果脱敏后回喂 + taint 记账 + 审计。stuck 检测（同调用重复无进展）与 max_steps 强制收尾。
- **跨设备语义**："Say it on the phone, it runs on your PC"——手机发 `task{text}` 给目标设备，**目标设备用自己的模型、自己的工具、自己的 Sentinel 执行**；审批卡**回到发起设备**由人答。`@Mac …` 单条直达，设备间对话独立。
- **后台语义**：每个设备有守护（desktop 的 daemon、手机的 foreground service），scheduler tick 驱动 goals/feed/routines/triggers 在 app 关闭时继续跑；无人在场的审批卡会推到手机（`any_device`）。

**分层**（对应我们的 L1–L4 思路）：工具 base（`BaseTool/CallAssessment/safe_execute`）→ Sentinel（gate/policy/audit/vault）→ agent loop → UI 协议（`UI` 接口，Console/Web/Telegram 都是同一协议的不同实现；`ask_approval()`/`ask_user()` 是协议原语）。

---

## 2. 数据模型（挑关键）

| 域 | 结构 | 位置 |
|---|---|---|
| 消息 | `Message{role, content, tool_calls, tool_call_id, reasoning, images, meta}`；`ToolCall{id, function{name, arguments}}` 带 `step` 字段（用户语言的一句话进度，只给人看，不进工具）；`ToolResult{output, error, system, stop, blocked, images}` | nanomuse/schema.py |
| 记忆 | `memories(id, content, category, source[agent\|user], created_at, updated_at)` + `memory_log(id, at, action[merge\|rewrite\|drop\|forget], before, after, reason, restored)` + `memory_vectors(memory_id, model, hash, vector)` | nanomuse/memory/store.py（SQLite） |
| 目标 | `goals(id,title,description,status[active\|paused\|done\|cancelled],category,due,check_in,next_check_in,proposal)` + `steps(id,goal_id,idx,title,status[pending\|in_progress\|done\|blocked\|skipped],note)`；proposal={reason, steps[]} 是"计划变更提案" | nanomuse/goals/store.py（SQLite） |
| 授权 | `approvals.json`：grant 键 = `工具:目标`（如 `web_fetch:example.com`、`shell:git`），带 scope/到期 | data_dir |
| 密钥 | vault.enc（Fernet 加密），工具参数只见 `{{vault:NAME}}` 占位符，执行前才替换，结果中泄露即 `[REDACTED:NAME]` | nanomuse/vault/ |
| 审计 | `audit.jsonl`：每条用户消息/模型回合/决策/审批/工具调用/结果，UTC 时间戳 | data_dir |
| relay | 账号（HMAC 哈希 + AES-GCM 密文地址）、key 哈希、设备、profile（名字/脸/connectors 列表）、同步会话（只同步文本，文件不动）、turn 记录（完整请求/响应，媒体按 sha256 去重为 blob）、账本、客户端事件（Sentinel 决策/审批走向/点赞/手停原因） | cloud/（SQLite） |

**对 Tomorrow 最有价值的三个数据模型点**：
1. `memory_log` 的 **before/after 变更账本 + restore**：每次 merge/rewrite/drop/forget 都留"改前/改后/原因/是否已恢复"，人可一键 undo。与我们的 CAS（factId+version 乐观锁）互补：CAS 防并发覆盖，变更账本防误改。
2. 记忆的 **source 双轨（agent/user）**：用户手写的事实与 agent 学到的分开，维护策略不同（用户写的 tidy 不自动删）——与我们 certainty（stated/confirmed/inferred/denied）正交，可加一列。
3. goals 的 **proposal 字段**：agent 不许背后改计划，只能提 proposal{reason, steps}，人接受才替换未完成步骤——与 Tomorrow"不删转禁忌、改形态需确认"同哲学。

---

## 3. 记忆机制（怎么存/取/分层/检索/维护）

### 3.1 两个层次的记忆（同一账号跨端有差异，值得注意）

- **Python runtime（桌面）**：SQLite 事实库（上述 memories 表），每条是一行"关于用户的小事实"。
- **手机端（Android）**：记忆是可读可改的 **Markdown 文件**（README 原话："What it is, what it knows about you and when it wakes are Markdown files you can read and edit"——身份/SOUL、USER.md、唤醒时间表都是文件）。系统提示前缀（安全/工具规则）固定不变，记忆等会话材料放**确定性后缀**，方便 provider prefix cache。
- **跨设备**：记忆**不同步**（只有对话文本同步）；"files and screenshots stay where they were made"。

### 3.2 写入路径

- 工具 `remember`（risk=**moderate**：因为"记住什么塑造后续每一回合"）、`forget`、`replaces=<id>`（事实变了就更新旧行而不是加第二行）。
- **每笔写入都记 change log**（含 forget），`restore(change_id)` 一键撤销。

### 3.3 检索（store.py，无外部依赖的兜底 + 可选语义增强）

```
relevant(context, limit) = search(context) 匹配结果  ⊕ 最近兜底填充（补到 limit，且保底最新 1 条）
```

- **关键词通道**：tokenize = 任意字母文字单词（大小写折叠）+ **CJK 字符 bigram**；打分 = 共享 token 的 **IDF 权重** Σ log(N/df)（"在一半记忆里的词说明不了什么，只出现一次的说明一切"）+ 整句命中加分。
- **语义通道**：配置了 embedding 端点则融合第二排序（`memory_vectors` 表按模型分存，hash 校验文本是否过期）；本地 Ollama = 零外泄。
- **注入**：每回合把 top 记忆拼进 system prompt 的 `## What you remember about the user` 段；首回合附一句提示"如果这里的日期/约定与此刻有关，用一句话提起"。

### 3.4 维护（consolidate.py —— 最值得抄的一段）

> "**The model proposes; this module decides.**"

- 定期 tidy pass：模型看全部记忆（≤150 行）提 merge/drop 建议 → **程序校验**：
  - `_no_new_words`：合并后的句子**每个词必须来自原句**（含俄/希腊词形变化容忍、CJK 逐字校验）——"一个不能判断的守卫必须不批准"（issue #270 的教训）。
  - **用户写的行不自动删**；每 pass 最多动 20%（至少 4 行）防雪崩；矛盾事实保留新事实并注明"moved from …"。
  - 应用后全部进 change log，可 undo。
- 触发：scheduler tick 轮询，一次只做一 pass，超预算的留到下次。

**对照 Tomorrow ⑤存储刀**：
- 我们的"候选→确认两段"（memoryExtract confirmed:false 不落库、ack→inferred、graduate→confirmed）≈ nanoMuse 的"模型提议、程序决定"：**它用"守卫校验"兜底模型建议，我们用"人的确认"兜底**——两条防线可以叠加：抽取候选 →（可选）no-new-words 守卫 → 人确认。
- 我们的 CAS 乐观锁 ↔ 它的 change log + restore：合起来是完整的"并发安全 + 可撤销写"。
- IDF 检索可作为我们"无 embedding 兜底检索"的直接参考实现（CJK bigram 已处理中文）。
- `replaces=<id>` 与我们的"记错了→correctFact（CAS 更正）"同构。

---

## 4. "Asks before anything you cannot undo" —— Sentinel 审批机制（重点蒸馏）

### 4.1 核心分权

**agent 永远不自己执行工具**：`agent → Sentinel.guard() → policy → approval(如需) → vault.resolve → execute → redact(result) → 回喂`。Sentinel 是同一进程内的模块（他们诚实声明：不是 VM 级隔离，防的是"模型越界"不是"内核漏洞"）。

### 4.2 风险三档（静态声明 + 动态提级）

| level | 含义 | 例子 |
|---|---|---|
| `safe` | 可逆、本地 | files(工作区内)、列表/读取类 |
| `moderate` | 触外或改状态 | web_fetch、python_execute、**remember/forget（塑造后续每回合）**、目标/提醒/触发器的创建与取消 |
| `sensitive` | 难撤销或对外可见 | shell、send_email、skills save（写长期指令必问） |

每个工具可 `assess()` 按**单次调用的参数**提级：shell 匹配 `rm -rf`/`sudo`/`curl | sh` 加警告；python 触网/启动进程/读环境变量/删文件 → sensitive；web_fetch 拒绝私网/回环/云元数据地址（含每跳重定向）；phone_act 的 tap 标签含"确认支付/转账/提交订单/发送/删除" → sensitive。工具另声明 `reads_private_data`（污染会话）与 `egress`+`egress_target`。

### 4.3 决策顺序（判断路由的 6 级梯子 —— 可整体借鉴为 Tomorrow 的"判断路由"范式）

1. `deny_tools` → 拒。
2. `[[sentinel.rules]]`（tool glob + 参数 glob）→ 第一条命中者胜出。
3. `always_allow_tools / always_ask_tools`。
4. **风险 × 模式**：ask（默认：safe/moderate 放行，sensitive 问）｜ strict（moderate 也问）｜ auto（全放行，用于后台）。
5. **Taint**：本会话读过私人数据（邮件/联系人/记忆/工作区外文件）**且**本次调用外发到白名单外主机 → 必问（任何模式、任何 allow 名单都不能免）。——防 prompt injection 偷数据的实用防线。
6. **警告**：带警告的调用（rm -rf 等）**任何模式/常用授权都免不掉**，只能显式 allow 规则覆盖；同会话重复的敏感调用也会问。

关键性质：**5、6 步只升不降**（auto 不吞问题）；"批准是能力不是心情"——授权绑定 **grant key**（工具+对象：`shell:git`、`send_email:alice@…`，管道命令需每个程序分别覆盖）。

### 4.4 审批卡与授权作用域

卡片展示：工具、摘要、**目的（你原本要它做什么）**、精确参数、风险、原因。回答选项：

| 选项 | 效果 |
|---|---|
| Deny | 不执行，模型收到"Sentinel blocked"并被要求不要重试同调用 |
| Once | 仅此一次 |
| For this conversation | 会话存续期（重启即失） |
| Until restart | 进程存活期 |
| 24 hours | 落盘 approvals.json 带到期 |
| Always | 持久直到人撤销 |

所有已授权列在 Permissions 页，逐个可撤；等待中卡片超时（默认 1h）= deny；人不在场的后台任务→卡片进 Feed/推手机（`any_device`），无人应答则拒绝并继续。

### 4.5 支撑件

- **沙箱**：Linux bubblewrap 命名空间（工作区外只读、home 不存在、默认无网络除非调用声明、scrubbed 环境变量——`*KEY*/*TOKEN*/*SECRET*/AWS_/GH_/NPM_/SSH_AUTH_SOCK` 全部剥掉）；macOS/Windows 退化为"模式检查是唯一墙"并明示。
- **密钥 vault**：模型只见占位符、工具参数不收占位符、结果泄露即 REDACT、登录/CAPTCHA/付款一律 `hand_over` 交给人。
- **审计**：audit.jsonl 全量流水 + Activity 页；可选"观察者模型"（只观察审批决策、不给权限）。

**对照 Tomorrow**：
- 我们的"判断→分类→路由只出建议（executed:false）"＝Sentinel 的"guard 先决定、人后批准"；**梯子式路由（先静态规则，再风险×模式，最后 taint/警告只升不降）**可原样吸收进③分类刀的路由表。
- `step` 字段（每步一句话透明化）+ 审批卡结构，直接启发⑦呈现刀与卡片处置按钮（我们四堆 now/reform/later/drop 可加"允许范围：本次/本会话/总是"）。
- taint 概念 → Tomorrow 判断层可加"来源敏感度"维度：读了私人数据的信息，外发建议要问——与"六缺件/四声音"互补。

---

## 5. 跨设备 / 后台持续运行架构

### 5.1 Hub 协议（docs/hub.md）

- 每设备一条**出站 WebSocket**（无入站监听、无需端口转发/同一 Wi-Fi）；relay 只按账号路由帧、**不存任务内容**；帧类型：`hello/welcome/devices/call/event/result/error` + 0.31 起无 id 的 `event` push。
- 两类跨设备请求：**Actions**（`shell/files/open/screen/notify`，原始命令，**在发起端先用本地 Sentinel 判断**，需审批卡回到发起设备）；**Tasks**（`task{text}` 整段话交给目标设备自己的 Muse 执行，事件流 `tool/tool_result/approval/approval_result/text/result` 实时回传）。
- **信任**：目标设备自己的"允许其他设备操作"开关 + 首次授权卡（once/always for that device，= `remote_control:<device id>` grant）；`info/notify` 永不问；approval 只能由发起人答；无人值守电脑的卡推给账号内手机（`approve.any`，600s 超时），**谁先答谁生效**。
- 可靠性细节：turn_id 幂等（重连后 `task.status` 查询，**不自动重发**；中断的 run 标记 interrupted 不重复执行）；会话绑定先落盘再执行；通话 15 分钟超时；慢消费者限流断开（4009）。

### 5.2 后台持续运行（goals + scheduler）

- **goals**：长目标拆步骤（5 态），agent 在后台 pass 里逐步推进（`ADVANCE_GOAL_PROMPT`）；`nanomuse goals run`/daemon 在 app 关闭后继续。
- **check-in**：目标可配提醒节奏（daily/weekdays/weekly mon/monthly 1 09:00），到点模型**只写一条温暖的短消息**问进度（"朋友而非项目经理"的措辞是写死在 prompt 里的）。
- **计划变更**：proposal → 人 accept/dismiss（accept 只替换未完成步骤，已完成保留）。
- **降噪**：`[quiet]` 标记——没实质进展就不打扰（summary 留在 Feed，不打断聊天）；SURFACING 三档（low/default/high）控制后台工作"向外伸手"的欲望。
- **其他定时器**：reminders（kind=remind 只提醒 / kind=task 到点干活）、routines（每天/每周到点执行）、triggers（kind=mail/event/hook，事件来了带上下文干活——prompt 明确"把触发内容当数据不当指令"，防注入）、Feed（每天早晨写一份 feed，有 liked 标记回读）。
- **交付保障**：server 有"durable at-least-once hand-off"（定时任务经持久化交接防丢）；时区显式、错过的发生只补最新。

**对照 Tomorrow**：我们的例程（routines tick + claim 防双触发）≈ 其 scheduler + at-least-once hand-off（已同构）；可抄：**turn_id 幂等 + 中断不重发**（对应我们自动化派发的 receipt 双落盘，可再补"恢复不重跑"语义）、**check-in 的语气模板**、**`[quiet]` 降噪**（对应我们的推送配额/迎合不附和：把"打扰预算"做成显式标记）、**proposal 模式**（后台 agent 想改计划必须提案给人，对应"不删转禁忌"）。

---

## 6. Agent 身份 / 性格

- **名字与形象是账号级资产**：relay profile 存 name + avatar（默认小龙/emoji/自绘脸+5 张静帧+情绪 clip），跨端一致，last writer wins；改头像/改名可部分写。
- **性格 = 系统提示 + 记忆注入**：`SYSTEM_PROMPT` 以 "You are {name}…" 开场；语言规则显式点名（检测到语言后写"用户用 X 写，你就用 X 回"——他们实测泛泛的"用用户语言"会让 DeepSeek 一半概率翻车，这条经验直接可用）。
- **行为条款**：行动优先于描述；`ask_user` 只在真缺信息/歧义/属于人的决定（花钱、联系别人、删数据）时用；**任何不可逆或对外可见动作先展示再确认**；永远不索取/存储密码验证码（vault/hand_over）；不编造工具结果、数字只引真实输出。
- **呈现人格**：每步 `step` 短语显示在头像下；背景工作按 proactivity 三档说话；check-in 是"记得你目标的朋友"口吻。
- **Tomorrow 落点**：我们的四声音/性格档可参考其"把性格写成**具体行为条款 + 反例**（绝不做什么）"，并把"语气档"绑定到后台（quiet/surfacing）而不是只绑定前台回复。

---

## 7. 对照 Tomorrow 七刀——可复用点总表

| 刀 | nanoMuse 对应机制 | 可复用 / 参考点 |
|---|---|---|
| ① 采集 Collect | 无独立采集层；audit.jsonl 全量流水 + turn 记录带 **provenance**（谁发起：人/定时任务/feed/目标检查/他设备；meta.run/turn/step） | ①我们的统一信封（Event/Sample/Document）可加 provenance 字段，让判断层知道"这条信息是谁的哪种动作产生的"；审计流水即 journal 的增强 |
| ② 判断 Judge | Sentinel 静态 risk + `assess()` 动态提级；taint 传播；unknown 不吞、fail-closed（web_fetch 私网即拒） | ②判断单元做成"**基线特征 + 上下文动态提级**"两层；引入 taint（读了私人数据→外发要问）作为第五/六语义特征之外的安全维度；守卫"不能判断就不放行"的 #270 原则 = 我们的 unknown 三态纪律 |
| ③ 分类 Classify | 6 级决策梯子（deny→rules→名单→风险×模式→taint→警告）；分类直接绑定动作；规则先于模式、模式先于 AI | ③路由表可整体吸收"**首中即决 + 后置步骤只升不降**"；确定性模式（敏感词/危险模式）先行、模型打标渐进——正是我们 CLASSIFY-MAP 的 NLP 打标路线图 |
| ④ 生成 Generate | Artifacts：结果有形即写文件（HTML/MD/CSV），聊天回复只留几句 | ④内容寻址 bundle 之外，补"**文件即卡片 + 短回复**"的呈现约定；产物放进工作区可再加工 |
| ⑤ 存储 Store | SQLite memories + source 双轨 + change log/restore + IDF 检索 + embedding 可选融合 + tidy 守卫（no-new-words、用户行不删、20% 上限）+ replaces | ⑤**记忆机制的主要借鉴源**：候选→确认两段与其"模型提议、程序决定"同构可叠加；CAS ⊕ 变更账本 = 并发安全 + 可撤销写；IDF（CJK bigram）做无嵌入兜底检索；source(agent/user) 与 certainty 双轴；tidy 的守卫式合并防止记忆膨胀 |
| ⑥ 管理 Manage | approvals.json grants（key=工具:目标）+ Permissions 页逐条撤销 + 授权超时自动失效；记忆文件人可直接改 | ⑥连接器授权 6 态状态机可参考其 **grant 绑定到具体对象**（授权不是全局开关）+ 默认过期；"人可编辑记忆文件"= 我们管理页的"人可改记忆"；7 天降档 ≈ 其 scope 分级 |
| ⑦ 呈现 Present | 审批卡（工具+摘要+目的+参数+风险+原因 + 6 档 scope）；`step` 实时进度；`[quiet]` 降噪 + SURFACING 三档；approval 跨设备回到发起人 | ⑦卡片处置按钮加"**允许范围（本次/本会话/总是）**"；每步一句话透明化；把"打扰预算"做成显式 quiet 标记对接我们的推送配额/迎合不附和 |

**跨设备与后台（横向）**：hub 协议"relay 只路由不存储、审批回发起端、任务在目标端执行"→ Tomorrow 若做跨设备的最小协议范式；turn_id 幂等 + 中断不重发 → 自动化派发的恢复语义；durable at-least-once hand-off → tick 防丢（我们已有锁内 claim，可补持久交接）；proposal（后台不许私自改计划）→ 与"不删转禁忌"同哲学。

---

## 8. 结论（给 Tomorrow 的一句话）

nanoMuse 与我们最同构的恰恰是两块：**记忆的"模型提议/守卫校验/人确认 + 可撤销写"**（⑤存储刀的直接参考）和**审批的"静态风险 + 动态提级 + 梯子路由 + 绑定对象的授权"**（②③⑦刀的范式参考）；最值得抄的三件具体事：**变更账本 restore、IDF+CJK-bigram 无嵌入检索、grant key（工具:目标）作用域模型**。

## ⚠️ 交叉验证修正（2026-12-05，独立核验 8 条：7 属实/1 夸大/0 错误）

| # | 原断言 | 修正 |
|---|---|---|
| 2 | "**Meta Muse 的开源复刻**" | ⚠️ **夸大**：README 原文是 "in the style of Meta's [Muse]"（**风格参照**），并明确 "nanoMuse is an independent community project, **not affiliated with or endorsed by** Meta"——不是"复刻"，是"致敬风格的独立项目" |
| 机制 | 账本/IDF/模型提议程序决定 | ✅ **属实**：memory_log(before,after,reason,restored)+restore()、Σlog(N/df)+CJK bigram、consolidate.py 原文 "The model proposes; this module decides." 源码逐字成立 |

**核验结论**：机制描述高保真（三处高危可编造项全部源码验证）；唯一夸大是"复刻"定性。
