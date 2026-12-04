# 判断层全输入映射表（契约 v1）

> 阶段：第①步定契约（2026-12-03 裁定：证据化特征+现有规则裁决）
> 原则：**每个输入都必须回答：谁产生 → 谁消费 → 缺省值 → unknown 规则 → 允许影响什么**。
> 红线：decide 零模型调用、GET 零写入、judgment 输出无 score/confidence/percent/rank/streak 字段名（judge.test.mjs:383）。

## 一、现有输入面（judge4 消费，保持不动）

| 输入 | 生产者 | 消费者 | 取值 | 缺省 | 允许影响 |
|---|---|---|---|---|---|
| imp（条目重要度标签） | itemTags.js ruleTag | judge4.importanceOf | high/mid/low | **low**（未命中） | 重要性判定（high→important） |
| cap（所需容量） | itemTags.js ruleTag | judge4 CAP_RANK | high/mid/low | low | 容量门禁（需要>此刻→defer） |
| ctx（适用情境） | itemTags.js ruleTag | judge4 步骤 context | 工作/通勤/居家/休息 | 工作 | 情境匹配门禁 |
| rel（关系层） | itemTags/tagsOfTask | judge4 REL_RANK | core/mid/low | core（自有任务） | 关系门禁（太远→drop） |
| P.capacity/context/relation/timing（用户此刻状态） | scene-state/usage | judge4 | ok/tight/full 等 | — | 四参数裁决 |

## 二、证据化特征（新增，5 个语义问题）

> 对齐树形"5 维"位置；**字段化≠数值打分**：内容是"依据/状态"，不是 0-1 分数。
> 每个特征必带：`evidenceRef[]`（引现有证据链）、`basis`（rule/user/model）、`inputVersion`、`ruleVersion`、`evaluatedAt`、`validUntil`、`unknown` 规则。

### F1 重要性
- **回答**：对用户的目标/承诺/损失有什么影响？
- **权威来源**：用户明确表达（"很重要/必须做"）> 关系+金额+截止等规则依据 > 模型推断（最后）
- **消费者**：现有 importanceOf（judge4）——**只加第三态，不改 high→important 路径**
- **取值**：有依据的重要 / 有依据的不重要 / **unknown（依据不足/冲突/无法判断）**
- **unknown 规则**：不贡献重要性升降；不单独造成屏蔽/降级；仍参与整体排序（受截止/禁提/延期约束）
- **禁止**：未命中关键词 ≠ 不重要（现 itemTags 默认 low 是"未命中"不是"不重要证据"——迁移要逐步，不一次改完）

### F2 紧急性
- **回答**：有什么明确时间窗口？错过会怎样？
- **权威来源**：任务截止时间/日历时间 > 用户明说"今天必须" > 推断
- **消费者**：现有 valueOrder.window（排序链）——已有入口，本批只补"语义对齐"
- **取值**：已逾期 / 近期到期 / 未来安排 / 无期限 / **unknown**
- **禁止**：从"重要"直接推"现在急"（两件事）

### F3 新颖性
- **回答**：相对本账号已知内容，发生了什么变化？
- **权威来源**：identityKey 首现/更新/重复（候选管线已有，开关 TOMORROW_CANDIDATE_PIPELINE_ENABLED）
- **消费者**：**先旁路**（不进主链裁决）；诊断重复/更新
- **取值**：首次出现 / 有更新 / 重复 / **unknown**
- **禁止**：哈希不同 ≠ 语义新颖

### F4 可行动性
- **回答**：有没有明确下一步？缺什么条件？现有工具支不支持？
- **权威来源**：六缺件 gaps（缺件追问已有）+ 动作可用性（cardActions）
- **消费者**：缺件追问、动作入口；**执行前仍单独鉴权**
- **取值**：可推进 / 待补信息 / 当前不可用 / **unknown**
- **禁止**："能做"≠"已获准执行"；**≠ cap**（cap=要多少精力，F4=有没有下一步）

### F5 证据状态
- **回答**：当前依据是否存在、可定位、有冲突、待核对？
- **权威来源**：复用 evidence.js（EVIDENCE_TTL_MS=24h、freshUntil、quotes/refs）——**不新建第二套证据真相**
- **消费者**：证据有效性、冲突、待核对处理
- **取值**：已提供依据 / 待核实 / 缺失 / 冲突
- **禁止**：模型自信 ≠ 事实正确概率；**不设混杂的 confidence 字段名**

## 三、明确分离（防止混用）

| 概念 | 含义 | 与特征的关系 |
|---|---|---|
| cap（所需容量） | 处理这事要多少精力 | 独立输入，≠F4 可行动性 |
| ctx/rel（情境/关系） | 条目归属 | 独立保留，不进 5 特征 |
| 用户此刻状态（capacity/context/relation/timing） | 这个人现在的处境 | 裁决参数，≠条目特征 |
| 内部排序量（fastScore/queueScore） | 自研策略量，非概率 | 保留，注明"非校准置信度" |

## 四、反例（每个字段至少一条，写入测试）

1. 缺依据不能自动判"不重要"（unknown 保留）
2. 高重要度不能压过禁提/屏蔽/延期
3. 跨账号新颖性不串（identityKey 按 owner 隔离）
4. 过期信息不因分高复活（validUntil 生效）
5. 可行动但未授权不能执行（鉴权在动作前）
6. 模型不可用时规则主链仍运行（basis=model 的特征缺失→unknown，不阻塞）
