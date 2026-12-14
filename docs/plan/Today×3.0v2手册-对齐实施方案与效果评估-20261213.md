# Today × 3.0v2 手册 · 对齐实施方案与效果评估（2026-12-13）

> 承接《Today×3.0v2手册-交叉验证对齐分析-20261213.md》。本文只回答两件事：**每项差距怎么对齐（具体到文件/机制/开关）**，以及**对齐后的效果增强值不值（收益/成本/风险/测量方法）**。仍然只评估、不动代码。

---

## 一、评估框架

每项按 4 个维度打分：
- **对齐方式**：改动落点、是否加开关、是否改冻结契约；
- **效果（记忆质量收益）**：对“记得住、记得对、用得上”的提升；
- **成本**：代码面、token 开销、回归面（p5 门禁/冻结测试）；
- **风险**：错误记忆窗口、性能、兼容。

**效果测量方法（统一口径，做之前先立基准）**：
1. `evals/memory/` 现成基准：100 题问答 + 跨会话 6 场景 + 离线召回 103/119——对齐前后跑同一套，差集即效果；
2. 线上观测：`/api/health?detail=1`（parity/stores）+ 注入审计事件（`记忆注入：#…` 前缀统计：resident/index/omitted/retrieved 水位）+ pending 确认率；
3. 长对话保真：构造 150+ 轮会话，测“早期信息还能不能答上来”（针对刷新环）。

---

## 二、逐项评估

### ⚠️ 修正 P0-1「窗口记忆」：已符合，不再立项
- 重核结论：3.0 窗口记忆 = **当前对话最近 10 条注入 messages**；Today 的 messages 数组**本来就含本对话全史**（200k 预算裁剪兜底），等价且更强；episodes 检索档 = 3.0 的 `search_memory`（别的对话原话），两边都有。
- 动作：只在 `chat/reply.js:731` 附近补注释，写明「本对话历史 = 窗口记忆等价物；episodes = search_memory 等价物」，不改行为。

### P0-2「85% 水位 → 压摘要写回」刷新环
- 现状（2026-12-13 批次 A 复核修正）：**摘要写回已存在**——`chat/digest.js buildEarlierDigest`（M1 对话压缩 2026-12-06）把「窗口外旧轮」压成「前情摘要」，经 `chat/turn.js:133` 注入（规则版、零模型、kept/omitted 可观测、`essential` 保护防被预算挤掉）；即手册阶段二的「清远端原文→注入摘要」Today 早已实现。此前“截断即永久丢失”的判断是错的。
- 真正缺的：①水位**展示面**（批次 A 已加 `readLastContextWater`：tokens/limit/pct/level，纯内存）；②「85% 水位」触发口径——Today 的闸是“窗口条数上限 MESSAGE_PAGE_LIMIT 50”，按手册口径折算成“消息数/上限 ≥85%”即可，**不需要新增压缩逻辑**。
- 对齐方式（两步）：
  1. **水位三色展示**（低成本）：state 加 `contextWater {tokens,limit,pct,level}`，H5 顶栏 chip（复用 mem_lab 的 65/85/95 口径）；`/api/health?detail=1` 一并暴露。
  2. **规则版滚动摘要写回**（挂开关 `TOMORROW_CONTEXT_ROLLUP`，默认关）：当本对话历史 token 占用 ≥85% 时，把较早轮次压成 `## 更早对话（滚动摘要）` 块（规则提取：每轮用户原文一行，不调模型、零 token 增费），写回下轮注入，早期信息从“丢”变“一行摘要可答”。
- 效果：长对话（150+ 轮）早期信息保持，从 0 → 可召回。触发面窄（真长对话才触发），**开关默认关=零风险上线**。
- 成本：~150 行 + 1 测试文件；不动模型、不动冻结正则（摘要段放在 budget 之后拼装）。
- 风险：低（开关控制 + 只做规则版）。
- **建议：降为 P1（原文件核对修正，见《3.0原文件核对-手册vs原码vsToday》）**：原码也只有水位**显示**（`a_server.py:103` water_level=消息数/40），没有触发/压缩/写回实现——属“手册愿景”，不是补 3.0 的缺口。水位三色展示照做（低成本），滚动摘要写回保持开关默认关。

### P0-3「判定即落库」（AUTO_COMMIT 对齐）
- 现状：候选确认闸默认开（`chat/admission.js` 只 commitStated），自述非明说也进待确认；3.0 是 `action=store` 直落。
- 对齐方式（分级直写，不完全照搬）：
  - `subject=self && certainty=stated && 锚点通过` 的候选 → **当轮直写**（默认对齐 3.0）；
  - `inferred / denied / taboo / 问句` → 仍进待确认（3.0 的 skip 也不存推断——两边口径一致）；
  - `TOMORROW_MEMORY_AUTO_COMMIT=0` 回退到旧闸（开关已在，改的是**默认值**）。
- 效果：记忆实时性 ↑（聊完就有，不用等点确认）；错误窗口 ↑（少一道人工兜底），但版本史+更正+删除指纹都在，可撤销。
- 成本：默认值 + 部署清单 + 2-3 个 admission 测试更新；回归面小（都是既有开关路径）。
- 风险：中（错记一段话的直接代价变大）。缓解：只放开 stated+self，其余不动。
- **建议：做（唯一真 P0）**：原码有硬条款「碳基存储意图不可被覆盖」（`prompts/classifier.txt:54-57`）+ action=store 直落、skip 不存、推断不进——Today 的确认闸偏离原码，按原码口径对齐：意图优先 + 自述直写 + 推断/禁忌仍待确认。

### P1-4 画像结构化 CAS
- 现状：资料 store 已有 CAS（`store/profile.js` `expectedVersion/hash/operationId`）；「四个自我」是 sampleCount 规则版，**证据不落版本**。
- 对齐方式：把 type=profile 的抽取候选（已在 facts 里）→ 派生写入资料 store（CAS 版本 +1），注入常驻档；四个自我作为读模型装饰层保留。
- 效果：画像从“规则快照”变“有证据、可版本、可更正”，对齐 3.0 prompt_mutable + xagent user_profile；注入更稳定（不随样本抖动）。
- 成本：中（~200 行 + 测试）；风险：低（复用既有 CAS）。
- **建议：做（P1 里价值最高）。**

### P1-5 可观测面板
- 对齐方式：health detail 加 `memoryInjectAudit`（最近 20 条 `记忆注入：` 解析为 JSON）；记忆页加「注入审计」区块 + 水位 chip（复用 P0-2 的 water）。
- 效果：调试“为什么没想起来”从查日志 → 一眼看水位/省略/注入清单（对齐 3.0 “审计即功能”）。
- 成本：低（前端一区块 + health 聚合函数）；风险：无。
- **建议：做（性价比最高）。**

### P1-6 记忆页 sha256:16 锚点
- 对齐方式：fact 行显示 `contentHash` 前 16 位（字段已有），点击复制全哈希。
- 效果：跨介质溯源（对 memory.json 行 / 检索命中 / 注入事件）。
- 成本：极小。**建议：顺手做。**

### P2-7 R4 内容检索挂开关
- 评估：R4 是 Today 超出主标准的增强（xagent 也做检索）；主标准“全量永不自动注入”是克制设计。**建议保留默认开**，只加 `TOMORROW_MEMORY_R4` 开关供对照实验；不主动关闭。

### P2-8 多智能体三层隔离：N/A，另立项（需 8720/8750 形态，不是补丁级改动）。

---

## 三、推荐路线（三阶段，每阶段独立可验）

| 阶段 | 内容 | 预计改动面 | 效果验收 |
|---|---|---|---|
| **S1（低成本高收益）** | P0-2 水位三色 + P1-5 注入审计面板 + P1-6 锚点 + P0-1 注释 | ~1 个测试文件 + 前端 2 区块 + health 聚合 | 面板可看；p5 全绿 |
| **S2（机制对齐）** | P0-2 滚动摘要写回（开关默认关）+ P0-3 分级直写（部署配置） | chatContext + admission + 部署清单 | evals/memory 前后对比；长对话保真测试 |
| **S3（画像闭环）** | P1-4 画像 CAS | profile 派生 + 注入 | 四个自我 sampleCount 版本可回放；注入稳定 |

每阶段结束跑：`node scripts/run-p5.cjs` + `npx tsc --noEmit` + `frontend-guard` + 对应 evals/memory 基准，记录前后差集。

---

## 四、总体结论

- 六项差距里，**两项是“口径误会”**（窗口记忆已符合、四路落盘形态不必照搬），真正要做的是 **4 件事**：水位+滚动摘要、分级直写、画像 CAS、可观测面板（含锚点）。
- 全部方案都设计成**开关或纯增量**：默认行为变化只有 P0-3 一处（且可回退），其余不碰旧路径——这是把“对齐”和“稳”同时保住的唯一做法。
- 效果上，**真正改变记忆质量的是 S2/S3 两项**（长对话保真 + 画像稳定注入），S1 是让它们可被看见、可被测量。

---

## 五、最终执行方案（2026-12-13 以 3.0 原码为硬标准核定）

> 依据《3.0原文件核对-手册vs原码vsToday》§三/§四。原则：原码硬标准、手册愿景挂开关、Today 超配保留；每步带测试 + p5 门禁，部署单独一步。

### S1 · 唯一 P0（对齐原码硬条款）：判定即落库
1. `chat/admission.js`：AUTO_COMMIT 默认对齐原码——`subject=self && certainty=stated && 锚点通过` 当轮直写；`inferred/denied/taboo/问句` 仍待确认（原码：store 直落、skip 不存、推断不进）。
2. `memoryExtract.js`：把「存储意图不可被覆盖」落成规则——命中「记住/存/写下来/记一笔」时候选 `confirmed:true`（对齐 `classifier.txt:54-57`）。
3. 部署清单：`TOMORROW_MEMORY_AUTO_COMMIT=1`（回退 =0）；更新 `admission.test.mjs` + 新增意图优先用例；env-registry 不新增（既有开关）。

### S2 · 对齐原码显示口径 + 面板（低成本高收益）
4. 水位三色：`chatContext.js` stats 已有 token 口径 → state 加 `contextWater {tokens,limit,pct,level}`（对齐 `a_server.py:103` 的显示口径，Today 用 token 占比折算）；H5 顶栏 chip + health detail。
5. 可观测面板：health detail 加 `memoryInjectAudit`（最近 20 条「记忆注入：」解析）；记忆页「注入审计」区 + 每 fact `sha256:16` 锚点（`contentHash` 前 16 位）。
6. 身份段：persona 已内化「你是 Tomorrow」，无需新增（对齐 `_load_prompt_b1` 身份段的目的已覆盖）。

### S3 · 手册愿景（开关默认关）
7. 滚动摘要写回：`TOMORROW_CONTEXT_ROLLUP=0`——≥85% 水位时把较早轮次压成「更早对话」块写回下轮注入（规则版，不调模型）。
8. ~~缓存月轮转~~：**N/A**（Today 无按日 JSONL 缓存对象，FTS+memory.json 已替代；该项只在 mem_lab 适用，已做）。

### S4 · P1 能力（可选批次）
9. 画像 CAS：fourSelf 观察序列 → 资料 store（`store/profile.js` 已有 CAS）派生写入版本化画像，注入常驻档。
10. `TOMORROW_MEMORY_R4` 开关（默认开，供对照实验）；`TOMORROW_TIME_ON_TOP` 可选实验开关（时钟置顶，破前缀缓存，成本实测）。
11. web_search：如做，`TOMORROW_TAVILY_KEY`（**严禁硬编码**，对齐原码的安全缺陷修正）。

### 验收口径（每阶段）
`node scripts/run-p5.cjs`（全绿）+ `npx tsc --noEmit` + `frontend-guard` + `evals/memory` 基准前后差集 + 线上 `/api/health?detail=1`（parity/stores/contextWater/memoryInjectAudit）。

### 不动（Today 已超配原码，保留）
pinned→resident 注入、时间双通道+timeContext 归一、日期检索、窗口记忆（本对话全史）、删除指纹、配额 2000、注入审计事件、四哈希链。
