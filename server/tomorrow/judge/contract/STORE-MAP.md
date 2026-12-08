# 存储层契约（STORE-MAP v1）

> 阶段：树形七阶段 ⑤存储（半刀：三层结构 + 画像闭环）。先定契约，再实现，不接生产裁决。
> 依据：PIPELINE-4 阶段4（存储三层：原始→中间→呈现）+ 6.2（画像链路闭环：样本→memorySummary→userFacts→判断层上下文）、TODAY-MASTER 4.3（WebDAV 双向 aboutUser/aboutSpark，服务端为真相源）。
> 铁律：**只复用现有 store，不新建存储引擎**；画像无依据→unknown 不猜；userFacts 新结构挂现有 memory store。

## 一、三层结构（原始→中间→呈现）——现状映射（本刀冻结）

| 层 | 是什么 | 现有挂载点（真相源唯一） | 本刀动作 |
|---|---|---|---|
| **原始** | 采集样本/事件 | `tomorrow_events`（eventJournal：10 channel、deleted_at 软删、identityKey 去重、contentHash）；fixtures A 级参考样本 | 只消费不动；Event/Sample/Document 信封归 ①COLLECT-MAP |
| **中间** | 事实/偏好/禁忌/关系 + 画像 | 事实与禁忌：`data/memory.json`（createMemoryStore：type=fact\|taboo，certainty=stated\|confirmed\|inferred\|denied，decay/lastRefreshedAt，CAS 乐观锁）；偏好：preferences/brief_preferences/owner_preferences（StorePort）；关系：relations(020)+personAtlas(026)；画像：profile_state(021 建表)+personProfile JSON 域 | **新增 memorySummary + userFacts，挂 memory.json 顶层 `profiles`（本刀核心）** |
| **呈现** | 批次/卡片/简报 | batches+widgets（内容寻址 hash）、briefs（templateId/version/capabilities）、diaries、tasks 视图 | 只读不动 |

**真相源唯一**：每层只认上表挂载点；legacy `.data/store.json`（lib/store.js，9 键 settings/memories/cards/batches/tasks/messages/feedback/usage/automation）是受保护 demo 状态——**只读不动、不并入三层**。

## 二、画像闭环契约（memorySummary → userFacts → 回喂判断层）

```
采集样本(tomorrow_events)
  → 记忆事实 memory.json facts（仅 stated/confirmed）
  → memorySummary（记忆摘要：长文叙事）
  → userFacts（结构化画像：挂 memory.json profiles）
  → 回喂判断层上下文（judge context profile 块）→ judge4/decide
```

### 2.1 memorySummary（记忆摘要）

```
{
  profileId: 'prof-<uuid>', kind: 'memorySummary', actor,
  state: 'ready'|'draft'|'stale',
  text: 长文摘要,                      // 对齐实测 /v1/memories/overview（state=ready，fullContent 长文）
  plainContent?,                       // 可选纯文本
  generatedFrom: { sourceIds:[factId], fingerprints:[sha256] },  // 复用 memory.js inferenceBasis 口径
  version, generatedAt, updatedAt,
  expiresAt: null,                     // 默认 null=不设 TTL，随来源失效
  unknown: []                          // 未能纳入的来源（不猜）
}
```

- **生产者**：夜间整理/刷新 agent（契约先行；现有 nightlyRebuild.js 出计划 + memoryRefresh.js 刷新；LLM 合成 = 断点「S4→S5 记忆构建」）
- **消费者**：`/api/memories/overview` 读面（StorePort.memories 投影）、userFacts 生成器输入
- **版本**：schemaVersion 冻结 `store-profile/1`；每记录 CAS version+1
- **有效期**：无固定 TTL；generatedFrom 指纹与来源事实失配（被更正/否定/删除）→ `state='stale'` 撤下（复用 memory.js retireUnsupportedInferences 撤下语义）

### 2.2 userFacts（结构化画像）

```
{
  profileId, kind: 'userFacts', actor,
  facts: [{ key, value, basis:[factId], certainty:'stated'|'confirmed'|'inferred',
            domain?, updatedAt, unknown:false }],
  tabooRefs: [factId],                 // 禁忌只引用，不回填正向画像
  conflicts: [{ key, candidates:[factId], resolved:null|factId }],
  version, updatedAt,
  generatedFrom: { sourceIds, fingerprints },
  expiresAt: null
}
```

- **生产者**：画像生成 agent（输入 memorySummary + 事实库；**只结构化 stated/confirmed**；inferred 必须显式标 certainty 且不作权威）
- **消费者**：判断层上下文组装（回喂）——`STORE_PROFILE=1` 时 judge context 增加 profile 块（facts+conflicts+tabooRefs），与现有 capacity/context/relation/timing 并列；关时不读
- **版本**：schemaVersion `store-profile/1`；每记录 CAS version
- **有效期**：无固定 TTL；basis 任一来源事实被否定/删除 → 该条目撤下；expiresAt 可选

## 三、复用现有 store（不新建存储引擎）

| 现有 | 复用方式 |
|---|---|
| StorePort（sqlite/json parity，STORE_BACKEND） | 呈现层读面不动；本刀**不新增 SQL 表** |
| memory.json（createMemoryStore） | userFacts/memorySummary 挂顶层 `profiles` 键；读校验只查 `version===1 && facts[]`，新增键向后兼容（旧文件可读可写）；同锁（withFileLock+persistStateAtomic）、同 CAS、同四哈希 |
| memory/projection.js（withMemoryProjection） | 可选投影：profiles→SQLite 读面（仅读投影，真相源仍是 memory.json） |
| memory.js inferenceBasis + retireUnsupportedInferences | userFacts 撤下机制原样复用（来源指纹失配即撤） |
| events/state.js（tomorrow_day_state + tomorrow_events） | 原始层真相源；**画像不写 day_state**（GET 零写入红线） |
| memory/retrieve.js（R1–R5，上限 5 条） | 按需检索通道不变；profile 块是独立补充输入，不改检索口径 |

**新增最小面**：
- `server/tomorrow/memory/profile.js` —— profiles 读写（saveProfile/getProfile/listProfile，走 createMemoryStore 事务）
- `server/tomorrow/judge/storeContext.js` —— 回喂组装（读 userFacts → judge context profile 块）
- 生成器（LLM 合成）为断点：契约先行，规则版占位，**不接真实模型**

## 四、unknown / 冲突规则

```
· 字段无依据 → unknown（不猜、不默认；禁 value||'default' 兜底吞 unknown）
· certainty=inferred → 不进正向画像；如纳入必须显式标 certainty='inferred' 且 basis 保留
· certainty=denied → 永不进 userFacts；已有条目 basis 命中被否定事实 → 撤下
· 冲突：同 key 两事实矛盾 → 标 conflicting 回喂（conflicts 列表），不得静默选新弃旧；
  仅用户显式确认后 resolved
· taboo → 不进正向画像；回喂只走门禁通道（禁提/屏蔽），不得当偏好
· 过期：expiresAt 过点不读；generatedFrom 指纹失配 → 撤下（复用 nightly inference 撤下语义）
· 旁路：STORE_PROFILE=1 默认关；关=不生成/不读取/不回喂，判断层行为零变化（GET 零写入）
```

## 五、反例（6 条，必须覆盖）

1. 来源事实被否定/删除 → userFacts 相关条目撤下，不得继续回喂旧画像（basis 指纹失配检测）
2. 同 key 新旧矛盾 → 标 conflicting 回喂，不得静默选新弃旧
3. taboo 当偏好回喂 → 禁止（只走门禁通道）
4. STORE_PROFILE=1 关闭 → 判断层输出与基线完全一致（含 GET 零写入）
5. 画像字段缺依据 → unknown 回喂（unknown[] 记录），不得默认值填充伪装有依据
6. memorySummary 与 userFacts 不一致 → 回喂以 userFacts（含 basis 指纹）为准；摘要仅叙事，不得覆盖结构化事实

## 六、验收（旁路阶段）

```
① 三层映射表落地（每层真相源唯一，无第二写入方）
② profiles 挂 memory.json 向后兼容（旧文件无 profiles 可读可写；新增键不破坏读校验）
③ 闭环旁路可跑：facts → summary（规则版占位）→ userFacts → 回喂
   （开关开 = judge context 出现 profile 块；关 = 无 profile 块）
④ 反例 6 条全绿
⑤ 不改生产裁决（STORE_PROFILE=1 默认关 = 行为零变化）
```

## 七、实现形态（先旁路）

```
放置：server/tomorrow/memory/profile.js（profiles 读写）＋ server/tomorrow/judge/storeContext.js（回喂组装）
输入：memory.json facts（stated/confirmed）→ 规则版生成器占位（不接真实模型）
输出：memorySummary + userFacts（挂 memory.json profiles）→ judge context profile 块
开关：STORE_PROFILE=1 默认关（未设=关，行为零变化）
半刀边界：本刀只冻结三层结构与画像闭环契约；生成器实现、回喂采用均属后续刀，不在本刀落地
```
