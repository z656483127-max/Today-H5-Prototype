# 证据与版本契约（契约 v1）

> 阶段：第①步定契约。目标：特征与证据的版本绑定 + 失效传播，不新建第二套"证据真相"。

## 一、复用现有证据链（evidence.js）

```
现状（已核实）：
  evidence.js：EVIDENCE_TTL_MS=24h（自研新鲜度常量）
  结构：quotes（原文引用）/ refs / freshUntil
  savedResultFacts 已喂给 feed brief
→ 新特征的 evidenceRef[] 引用这套证据，不另建 schema
```

## 二、三个时间概念（分清，防机械联动）

| 时间 | 含义 | 到期动作 |
|---|---|---|
| 任务截止时间 | 事情什么时候要完成 | 进入"已逾期"排序档 |
| 证据新鲜度（freshUntil） | 这份证据何时要重新核对 | 停止沿用旧推断 / 请求更新 / 标记待核对 |
| 特征评估有效期（validUntil） | 这条推断适用到何时 | 特征作废，重新评估 |

**铁律：证据到期 ≠ 任务到期 ≠ 删除任务。** 到期只影响"推断能不能继续用"，不影响任务本身的存在与截止。

## 三、特征版本绑定（每个特征必带）

```json
{
  "feature": "importance",
  "value": "unknown",
  "basis": "rule | user | model",      // 产生方式
  "evidenceRef": [                      // 真实可解析引用（见下）
    { "owner": "own-…", "objectType": "task", "objectId": "task-…",
      "quote": "原文片段原文片段…", "itemIndex": "item:0", "occurredAt": "ISO" }
  ],
  "inputFingerprint": "sha256(输入原文+截止时间+处置)",  // 确定性输入指纹（不用编造的版本号）
  "ruleVersion": "itemTags.v2",         // 规则版本
  "evaluatedAt": "ISO 时间",
  "validUntil": "ISO 时间 | null"       // 评估有效期
}
```

## 四、失效传播（谁变→谁作废）

| 触发 | 影响 |
|---|---|
| 输入变化（任务文本/截止/处置变更） | 该输入派生的特征作废，重新评估 |
| 证据失效（freshUntil 过期） | 引用该证据的特征标"待核对"，不沿用 |
| 模型失败/不可用 | basis=model 的特征缺失→unknown（不阻塞规则主链） |
| 规则版本升级（itemTags.v2→v3） | 旧 ruleVersion 特征作废，按新规则重算 |

## 五、放置约束（裁定的）

```
· decide 与 Feed GET：零模型调用、零写入特征（静态审计锁定）
· 模型推断：受控上游/后台任务完成 → 结果绑定证据版本 → 持久化
· 读取链：只读消费已落库的特征
· 归层：上游是流程位置；模块按职责归层（模型判断模块不因"后台运行"就登记成 L1 采集）
```

## 六、反例

1. 证据过期 → 特征标待核对，任务不下架
2. 输入版本变化 → 旧特征不复用
3. 模型失败 → 特征 unknown，主链照常裁决
4. 特征有效期内重复读取 → 不重算（幂等）


---

## 五、GPT 复审修正（rev2）

### 5.1 证据引用落实到真实结构（evidenceChain.js:21 现状）

- 现有任务证据链：sourceText / quotes / refs / occurredAt / freshUntil
- 引用可能是条目级 `item:0`——**不保证存在统一 ev_... ID，也没有 task.v3 版本号**
- 引用契约（每个引用至少含）：owner（哪个账号）/ objectType（任务|事件|记忆）/ objectId / quote（原文片段）/ itemIndex / occurredAt
- 版本绑定用**确定性输入指纹**（sha256(原文+截止+处置)），不编造版本号

### 5.2 时间规则补两条

- **validUntil=null 不代表永不过期**——仍检查输入指纹与引用证据新鲜度
- **紧急性随时钟变化**：任务文本没改、输入指纹没变，跨过时间窗口也要更新——读取时做零副作用确定性时间推导（windowOf(task, nowMs)），或后台边界刷新；两者都不需要 GET 调模型
- "有效期内重复读取不重算"不阻止必要的时间推导（时间推导是确定性计算，不是模型重算）
