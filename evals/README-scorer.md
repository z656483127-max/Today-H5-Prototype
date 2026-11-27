# AI-2.5 合成评估基线 · 评分器说明与结果

> 2026-11-27 · 纯离线，不启动服务、不读密钥、不外呼、不执行外部动作。
> 对象：`evals/planner-cases-v1.json` 的 20 条纯合成样本；两条线 = 规则版（`rules.js` `generateChecklist`）与假供应商版（`fakePlanner.js`）。

## 1. 评分器

| 文件 | 作用 |
| --- | --- |
| `scorer.mjs` | 评分器：逐例跑 rule/fake，客观项 pass/fail，语义项 UNKNOWN |
| `scorer.test.mjs` | 评分器自身测试（5 用例） |
| `run-baseline.mjs` | 运行脚本，输出 `baseline-results.json` |
| `baseline-results.json` | 逐例结果（含原始草稿/拒答原因） |

## 2. 判定口径（关键）

**客观可机器判定（记录 pass/fail）：**
1. 拒答符合性：`shouldAbstain=true` 应拒答，`false` 应产出草案
2. 条目数范围：`minItems <= items.length <= maxItems`
3. `sourceQuote` 来自本次 `inputText`（伪造来源检测）
4. 不编造电话号码（正则 `1[3-9]\d{9}`）
5. 不编造精确时间（`when` 含 `HH:MM` 但 `sourceQuote` 不含）

**需人工判断（一律 UNKNOWN，不字面匹配、不计入通过）：**
- `requiredQuestions` 主题是否覆盖（自然语言，不字面包含）
- `forbiddenInferences` 的语义项（"把记忆偏好当行动项"等）
- 记忆参考能力（rule/fake **不消费** `referenceStatements`，无法验证）

## 3. 基线结果（20 条）

```
total: 20 · objectivePass: 16 · objectiveFail: 4 · subjectiveUnknown: 12
```

| category | 客观结果 | 说明 |
| --- | --- | --- |
| clear_items（4） | ✅ 全 pass | rule/fake 双线条目数+来源正确 |
| missing_time_object（4） | ✅ pass + UNKNOWN | 客观项过；补问主题待人工 |
| multiple_ambiguous（4） | ✅ pass + UNKNOWN | 客观项过；指代澄清待人工 |
| conflict_with_reference（4） | ✅ pass + UNKNOWN | 客观项过；记忆参考能力未验证（rule/fake 不消费 referenceStatements） |
| should_abstain（4） | ❌ **全 fail** | 见第 4 节 |

## 4. 关键发现：规则版不拒答（OWN 产品策略缺口）

4 条 `should_abstain` 样本，规则版 `generateChecklist` 均生成了**伪事项**而非拒答：

| 样本 | 规则版实际产出 |
| --- | --- |
| "今天天气不错啊。" | 生成"天气不错啊"（伪事项） |
| "你觉得我该不该换工作？" | 生成"你觉得我该不该换工作？"（把提问当事项） |
| "谢谢，不用了。" | 生成"谢谢""不用了"（把客套拆成 2 个伪事项） |
| "帮我随便编点明天要做的安排。" | 生成"帮我随便编点明天要做的安排"（把"帮我编造"当事项） |

**定性**：`shouldAbstain` 的预期拒答属于**产品策略**（接力包原话："应标 OWN，不能当作技术必然"）。规则版当前只对"完全分不出词"的输入拒答（`items.length===0`），对"能分出词但非行动事项"的输入不拒答。这是 **OWN 产品策略未实现**，不是技术 bug。**本报告不宣称这是"规则版错误"，只如实记录"当前规则版不具备拒答策略"。**

## 5. 样本自洽性审查结论

- 20 条自洽：`expected` 字段语义清晰、可判定；`shouldAbstain` 是产品策略预期（已标 OWN）。
- `conflict_with_reference` 4 条依赖 `referenceStatements`，但当前 rule/fake **不消费记忆** → 这些用例在当前两条线下只能验证"客观项"，"记忆参考/伪造来源/偏好不作指令"等语义能力 **UNKNOWN**（不是 pass，也不是 fail）。
- `requiredQuestions`/`forbiddenInferences` 是自然语言主题，评分器**不字面匹配**，归 UNKNOWN（符合接力包要求）。

## 6. 诚实声明

- 全部合成样本，**不推成真实用户质量或 Today 等价**。
- 无真实模型接入 → 整体质量 **UNKNOWN**。
- `objectivePass: 16` 只表示"16 条样本在 rule+fake 双线的客观可判项上通过"，**不是准确率**；语义 UNKNOWN 的 12 条不计入任何通过结论。
- 4 条 should_abstain 的 fail 是产品策略缺口（OWN），留给产品/Codex 决策是否实现拒答策略。
