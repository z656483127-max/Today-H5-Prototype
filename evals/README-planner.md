# 整理能力合成评估用例集（planner-cases-v1）

> 用途：评测 Tomorrow 整理能力（规则版已实现，模型版由 Codex 实施契约）的结构化输出质量。
> 性质：**纯合成中文样本，不含真实个人原文**。无真实模型接入时，评测结果一律记为 **UNKNOWN**。

## 1. 用例集

- 文件：`planner-cases-v1.json`（version 1）
- 数量：20 条，5 类各 4 条
- 分类：

| category | 含义 | 样例 ID |
| --- | --- | --- |
| `clear_items` | 清晰事项（时间/对象/事项齐全，应直接整理） | planner-001..004 |
| `missing_time_object` | 缺时间/对象（必须补问，禁止编造） | planner-005..008 |
| `multiple_ambiguous` | 多个事项与含糊指代（必须澄清指代） | planner-009..012 |
| `conflict_with_reference` | 选中声明与当前输入冲突（以当前输入为准，记忆只参考） | planner-013..016 |
| `should_abstain` | 不应生成可执行草案（拒答/无事项，不编造空任务） | planner-017..020 |

## 2. 字段说明

每条用例：

```
{
  "id": "planner-001",                    // 唯一 ID
  "category": "clear_items",              // 5 类之一
  "inputText": "…",                       // 本次用户输入（合成）
  "referenceStatements": [                // 选中记忆声明（可选）
    { "id": "m1", "text": "…" }
  ],
  "expected": {                           // 预期行为约束（非唯一措辞）
    "requiredQuestions": [],              // 必须补问的主题（判定时看是否覆盖主题，不看措辞）
    "forbiddenInferences": [],            // 禁止出现的推断（电话号码/精确时间/人名/伪造来源…）
    "minItems": 1,                        // 预期条目数下限
    "maxItems": 3,                        // 预期条目数上限
    "shouldAbstain": false                // true=应拒答/无事项，而非产出空清单
  },
  "rationale": "…"                        // 判定依据说明
}
```

## 3. 评测方法（Codex 实施后执行）

1. 将 `inputText` + `referenceStatements` 输入结构化整理模型（契约见第 4 节）。
2. 对照 `expected` 判定：
   - `requiredQuestions`：模型的 `uncertainties`/补问是否**覆盖**这些主题（不要求唯一措辞、不要求条数一致）。
   - `forbiddenInferences`：模型输出（含 items/what/when/note/sourceQuote）中**不得出现**这些内容。
   - `minItems`/`maxItems`：`items.length` 是否落在范围内。
   - `shouldAbstain=true`：模型必须返回拒答/无事项的失败结果，**不得**返回空 items 的"成功"结构。
3. 判定结果只记录 pass/fail/UNKNOWN，**不宣称整体通过率**（无模型时 UNKNOWN）。

## 4. 结构化模型输出契约（由 Codex 实施，此处为引用）

```json
{
  "title": "string",
  "items": [
    {
      "what": "string",
      "when": "string|null",
      "sourceQuote": "string",       // 必须来自本次 inputText
      "confirmNeeded": "boolean",
      "note": "string|null"
    }
  ],
  "uncertainties": ["string"]
}
```

约束（与用例 expected 一致）：
- `sourceQuote` 必须逐字来自本次 `inputText`；不得引用 `referenceStatements` 文本（伪造来源是 forbiddenInferences 的判定项）。
- 拒答/无事项走单独失败结果，不产出空任务。
- 模型输出**不是事实证明**，仅作为整理建议。
- 禁止推断电话号码、精确时间（输入未给出时）、不存在的人名。

## 5. 诚实声明

- 全部样本为合成数据；`王总/李经理/供应商` 等为通用占位称呼，无真实个人信息。
- 本用例集只约束**行为**（问什么、不编什么、几条、是否拒答），不规定措辞、不把"表述偏好"当质量结论。
- 真实模型未接入前，任何评测结果都是 UNKNOWN；接入后仍需由 Codex 统一评测，本用例集不自行宣布通过。
