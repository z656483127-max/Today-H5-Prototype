# 分类层契约（CLASSIFY-MAP v1）

> 阶段：树形七阶段 ③分类（红圈后半刀）。先定契约，再实现，不接生产裁决。
> 依据：PIPELINE-4 3.2（多轴标签+路由表）、SPEC-第4层 4.1（分类规则）、ARCH ⑤（P5 决策内核）。
> 铁律：AI 只打标签，程序执行动作（可审计/可回滚/可灰度）。

## 一、四轴定义（定稿：SPEC v2 口径，confidence 归判断层不进分类轴）

| 轴 | 取值 | 用途 | 缺依据时 |
|---|---|---|---|
| **domain**（归属域） | work / life / health / projects / people | 记忆与卡片归属 | unknown（不猜） |
| **kind**（内容类型） | weather / brief / news / market / health / task / memory / insight | 选渲染模板 | unknown（不猜） |
| **intent**（用户意图） | inform告知 / act行动 / decide决策 / record记录 | **决定程序动作**（路由核心） | unknown（不猜） |
| **urgency**（时间紧迫） | now / today / week / later | 排序与通知 | unknown（不猜） |

**注意**：urgency 的取值**只认材料口径**（now/today/week/later）——p5 现有 low/normal/high/now 是自研枚举，**不得混用**（要做显式映射表，见 §四）。

## 二、路由表（标签组合 → 程序动作，核心）

| 标签组合 | 程序动作 | 证据等级 |
|---|---|---|
| intent=inform + kind=news/weather | 生成卡片（批次内，不打断） | B |
| intent=act + urgency=now | 卡片 + 通知 / 待办任务 | B |
| intent=act + urgency≠now | 卡片（不通知） | B |
| intent=decide | 询问卡（QA 选项） | B |
| intent=record | 写记忆 / 日记片段 | B |
| 同类被👎≥N 次 | 降该 kind 配额 + 冷却 | B |

**路由是"标签组合"不是单轴**：同 intent 下 kind/urgency 不同 → 动作不同；未知组合 → fail-closed（不动作，进待确认）。

## 三、unknown 规则（各轴统一）

```
· 任轴缺依据 → unknown（不猜、不默认）
· 路由时：unknown 轴 → 不进路由（fail-closed），进"待确认"队列
· 不得用 value||'default' 兜底吞 unknown（同判断层教训）
```

## 四、与现有模块的关系（防双轨）· rev2

| 现有 | 关系 | 处理 |
|---|---|---|
| p5/tagger.js（domain 8 类+intent 4+urgency low/normal/high/now） | 隔离模块，枚举与材料不符 | **仅显式映射可确认项，其余 unknown**（见下映射规则） |
| judge4（无分类轴） | 判断层，不消费分类 | 分类标签作为**独立输出**，先旁路 |
| feed/decide（裁决） | 消费 routing 结果 | 采用阶段才接（本批不接） |

### 4.1 P5 urgency 映射规则（rev2，裁定 2026-12-04）

```
· 仅 now → now（同名同义，可映射）
· low / normal / high → 一律 unknown（语义未核实：可能混有"重要程度"，
  不擅自把重要度换算成截止时间；待 P5 语义核实后再补映射表——状态：待核）
· later 不在 P5 枚举里（P5 无此值）；材料的 later 只来自真实时间窗口
→ P5 的 low/normal/high 不得映射到 today/week/later 任何一档
```

### 4.2 冷却阈值 N（rev2）

```
· 统一参数名 nThreshold（调用方显式传入）
· 未配置 → 冷却不启用（不猜 N，行为零变化）
```


## 五、实现形态（先旁路）

```
输入：条目（text/task/event + 判断层特征）
输出：{domain, kind, intent, urgency, unknownFlags} + 来源依据
放置：server/tomorrow/judge/classify/（新模块）
开关：CLASSIFY_BYPASS=1 默认关（行为零变化）
```

## 六、反例（必须覆盖）· rev2

1. 单轴 unknown 不得路由（fail-closed 进待确认）
2. P5 low/normal/high 不得映射到 today/week/later（rev2：P5 无 later；
   low/normal/high→unknown，仅 now→now）
3. 同 intent 不同 kind/urgency → 动作不同（组合路由生效）
4. 未知组合（材料没定义）→ 不动作（不能默认成卡片）
5. 分类标签不得覆盖禁提/屏蔽/延期（门禁优先）
6. 同一输入重复分类 → 结果稳定（幂等）
7. （rev2 新增）冷却 nThreshold 未配置 → 冷却不启用；配置后生效
8. （rev2 新增）空输入/继承键不误映射（GPT 三轮复审补充）

## 七、验收（旁路阶段）

```
① 4 轴标签输出（含 unknown）+ 来源依据
② 路由表按组合生效（6 组 B 级规则全测）
③ 与 p5/主链显式映射（无双轨混用）
④ 反例 6 条全绿
⑤ 不改生产裁决（开关关=行为零变化）
```
