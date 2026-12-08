# 采集层契约（COLLECT-MAP v1）

> 阶段：树形七阶段 ①采集（补刀）。先定契约，再实现，不接生产。
> 依据：PIPELINE-4 阶段1（采集规范化：Event/Sample/Document 三类型）、实测 6.1（tasks 11 类、health 指标 schema）。
> 铁律：规范化只做"结构化"，不改语义、不猜归属；不确定→unknown。

## 一、统一事件模型（三类型，补刀核心）

| 类型 | 是什么 | 来源 | 证据等级 |
|---|---|---|---|
| **Event** | 事件（有时点/有主题） | 任务/日历/对话/例会/提醒 | A（已有事件记录） |
| **Sample** | 采样（指标/数值/时间序列） | 健康指标/用量/花费/心率 | B（材料有 health 指标 schema） |
| **Document** | 文档（文件/长文本） | 文件/录音转写/截图/PDF | B（材料有文件版本链） |

**统一信封（三类型共用字段）**：
```
{ id, type, owner, occurredAt, source, identityKey, contentHash,
  payload,   // 类型专属内容
  entityRefs,// 归一后的实体引用
  unknown,   // 未能归一的字段列表（不猜） }
```

## 二、实体归一（补刀第二件，现状 0 处）

```
目标：同一个人/地方/主题的不同叫法 → 同一实体引用
规则（保守，不猜）：
1. 别名字典优先：用户明确的称呼（"我爸"→爸爸、"王总"→王总）只做【显式】映射
2. 角色归一：同一角色的多个名称（"我妈"/"妈妈"）→ 合并到角色 ID
3. 不确定合并 → 不合并（保留原文 + entityRefs 标 unknown）
4. 禁止：从"王总"推"客户"（角色推断要依据，没依据不猜）
```

**别名表来源**：①用户明确说（对话里"我爸"）②记忆里的固定称呼 ③**不来自猜测**

## 三、与现有底座的关系（防双轨）

| 现有（已在产线） | 复用方式 |
|---|---|
| eventJournal / events 记录（10 channel） | Event 类型直接复用；加 type 字段 |
| identityKey 去重 | 三类型共用（identity = owner+source+内容键） |
| 四哈希（SHA-256） | 内容寻址复用；Sample/Document 加类型前缀 |
| record.js（记录入口） | 采集入口复用，加类型路由 |

**不新建**：事件存储、去重机制、哈希机制——全部复用，只加"类型"和"归一"。

## 四、unknown 规则

```
· 类型无法判定 → type=unknown（不强行归 Event/Sample/Document）
· 实体无法归一 → entityRefs 标 unknown，保留原文
· 时间无法解析 → occurredAt=null + unknown 标记
· 禁止默认值填充（如"默认 Event""默认工作"）
```

## 五、反例（必须覆盖）

1. 健康指标走 Sample（不是 Event）——类型不能混
2. 同一称呼两个角色（"我"在对话里 vs 文件 owner）→ 按 source 区分，不合并
3. 别名归一必须有依据（用户明说/记忆固定），无依据不合并
4. 实体不确定 → unknown + 原文保留（不猜）
5. 时间无法解析 → null + unknown（不填当前时间）
6. 复用 identityKey 去重，三类型之间不误去重（同内容不同 type ≠ 重复）

## 六、验收（旁路阶段）

```
① 三类型信封（Event/Sample/Document + unknown）
② 实体归一（别名字典+角色归一+不猜）
③ 复用 eventJournal/identityKey/哈希（不新建）
④ 反例 6 条全绿
⑤ 开关 COLLECT_TYPES=1 默认关（行为零变化）
```

## 七、实现形态（先旁路）

```
放置：server/tomorrow/collect/（新模块）
输入：现有记录入口（record.js/事件）→ 补类型路由
输出：统一信封 + entityRefs
开关：COLLECT_TYPES=1 默认关
```
