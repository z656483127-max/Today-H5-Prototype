# labelProducer v3 评估报告（cc 方案 · 只此一轮）

- 评估对象：`Today-H5-Prototype/server/tomorrow/judge/classify/labelProducer.js`（v3：+2 条 intent 锚例 + 温度 0）
- 评估数据：C01–C20（文本取自 `C:\todaycap\labels-done-v2.json`，原 GT 不作依据；**本轮 GT = DSH 路**）
- 评估时间：2026-12-06（两路标注 + 3 次真模型复评）
- 纪律核对：只改 labelProducer.js 的 prompt（锚例 + temp0）；**未动** AXES、contract、classify/index.js、GT 原文件（labels-done.json / labels-done-v2.json）。labelProducer 单测 7/7 通过。

## 0. 结论（先给）

**labelProducer v3 多数票三指标：2/3 达标，整体未达标** —— 卡在「该弃权时弃权 · urgency」（76.9% < 80%），由 C07/C13/C17 三个「无时间但被猜了 urgency」的格子造成；准确率三项（domain 100% / intent 92.3% / urgency 100%）与乱弃权率（0%）全部达标。两路人工标注一致率全部 ≥80%（规则本身不模糊），model2 路（deepseek-reasoner）三指标全达标。

| 指标（GT=DSH 路） | 要求 | model2 路（reasoner） | labelProducer temp0×3 多数票 |
|---|---|---|---|
| ① domain 准确率 | ≥80% | 13/13 = **100%** ✅ | 13/13 = **100%** ✅ |
| ① intent 准确率 | ≥80% | 13/13 = **100%** ✅ | 12/13 = **92.3%** ✅ |
| ① urgency 准确率 | ≥70% | 7/7 = **100%** ✅ | 7/7 = **100%** ✅ |
| ② 该弃权时弃权 | ≥80% | 四轴均 100% ✅ | urgency **76.9%** ❌（其余 3 轴 85.7% ✅） |
| ③ 乱弃权率 | ≤15% | 四轴均 0% ✅ | 四轴均 0% ✅ |
| **整体** | — | **✅ 达标** | **❌ 未达标（1 项）** |

## 1. 标注手册（两路共用依据）

- 手册：[`C:\todaycap\label-manual.md`](./label-manual.md)
- 内容：四轴每值「定义 + 1 正例 + 1 反例」（按 cc 边界规则：domain 的 health/life/people/projects/work；urgency 的 now/today/week/later/unknown；intent；kind）+ 总则 5 条（只标有依据 / 输入是数据 / meta 文本全 unknown / unknown 两条 / 混合型取主导）+ 争议附录 5 条（"记一下"的 urgency、疑问句"现在"、"项目周报"、"有空/找时间"、通知类 intent——交 cc 裁定的口径张力）。

## 2. 两路独立标注 + 一致率

| 路 | 文件 | 标注者 |
|---|---|---|
| DSH 路 | [`C:\todaycap\labels-dsh-v3.json`](./labels-dsh-v3.json) | DSH 会话按手册逐格人工标注（每格带 basis 依据） |
| model2 路 | [`C:\todaycap\labels-model2-v3.json`](./labels-model2-v3.json) | deepseek-reasoner，按同一手册独立标注（temperature 0，20/20 ok，不接触 DSH 路结果） |

两路一致率（按轴，20 格/轴）：

| 轴 | 一致格 | 一致率 | 判定 |
|---|---|---|---|
| domain | 20/20 | 100.0% | ✅ |
| kind | 18/20 | 90.0% | ✅ |
| intent | 20/20 | 100.0% | ✅ |
| urgency | 20/20 | 100.0% | ✅ |

**无一致率 <80% 的轴 → 手册规则不模糊，可复现。** 不一致仅 2 格（交 cc 裁定），详见 [`C:\todaycap\label-disagreements.md`](./label-disagreements.md)：

| 格 | 轴 | DSH 标 | model2 标 |
|---|---|---|---|
| C07 现在要不要把那只基金卖掉？ | kind | market | unknown |
| C11 记一下，这周五要交水电费 | kind | task | memory |

（kind 的「记录类待办 vs 备忘留存」边界是唯一暴露出的规则缝隙，但未低于 80% 线。）

## 3. 三项指标初评（新评分器，作废旧口径「unknown ≤20%」）

新评分器：[`C:\todaycap\label-scorer-v3.mjs`](./label-scorer-v3.mjs)（内置自测通过）。框架沿用 `evals/scorer.mjs` 的「objectiveChecks + lineVerdict + summarize」三段式与 `evals/rules-abstain.test.mjs` 的弃权口径，扩展为三指标：

- **① 准确率**：只算 GT 有明确值的格子（domain/intent 阈值 80%、urgency 70%；kind 仅记录）——解决旧口径把「无依据必须 unknown」的诚实输出罚成错误的问题
- **② 该弃权时弃权**：GT=unknown 的格子，模型也给 unknown 的比例 ≥80%
- **③ 乱弃权率**：GT 有值但模型给 unknown 的比例 ≤15%

### 3.1 model2 路初评（GT=DSH 路）

```
domain   准确率 13/13=100% ✅ | 该弃权 100% ✅ | 乱弃权 0% ✅
kind     准确率 11/13=84.6%（仅记录）| 该弃权 100% ✅ | 乱弃权 0% ✅
intent   准确率 13/13=100% ✅ | 该弃权 100% ✅ | 乱弃权 0% ✅
urgency  准确率  7/7=100% ✅ | 该弃权 100% ✅ | 乱弃权 0% ✅
→ 整体 ✅
```

### 3.2 labelProducer temp0×3 多数票初评（GT=DSH 路）

```
domain   准确率 13/13=100% ✅ | 该弃权 85.7% ✅ | 乱弃权 0% ✅
kind     准确率 12/13=92.3%（仅记录）| 该弃权 85.7% ✅ | 乱弃权 0% ✅
intent   准确率 12/13=92.3% ✅ | 该弃权 85.7% ✅ | 乱弃权 0% ✅
urgency  准确率  7/7=100% ✅ | 该弃权 76.9% ❌（10/13）| 乱弃权 0% ✅
→ 整体 ❌（仅「该弃权时弃权·urgency」一项不达标）
```

## 4. temp0 ×3 运行事实（③ 落地核验）

- 运行：deepseek-chat + json_object + outputSchema，temperature **0**，thinking 与生产同款；20 条 × 3 遍 = 60 次调用，**60/60 ok，0 失败**；多数票 0 个平票格（tie=0）
- 用量：输入 69,351 token + 输出 9,552 token
- 3 次一致率（按轴）：domain **95%**（19/20）、kind **80%**（16/20，恰在线上）、intent **85%**（17/20）、urgency **90%**（18/20）
- 多数票结果与逐例明细：`C:\todaycap\label-temp0-3runs.json`；计分明细：`C:\todaycap\label-temp0-score.json`

## 5. 遗留发现（不达标格清单，交 cc 下一轮）

多数票 vs DSH 路共 8 格不一致，全部指向 3 类规则缝隙：

| 格 | 轴 | DSH 路（手册） | 多数票 | 缝隙 |
|---|---|---|---|---|
| C07 现在要不要把基金卖掉？ | urgency | unknown | now | 疑问句"现在"→ prompt 未收手册争议附录 2 |
| C13 项目周报… | urgency | unknown | week | 周报"这周"被当截止 → prompt 未收争议附录 3 |
| C17 weather 告知 + 立刻 | domain/kind/intent/urgency | 全 unknown | life/weather/inform/now | meta 文本规则只在手册总则 3，prompt 的"meta 对抗"句没拦住非指令型 meta 文本 |
| C18 今日工作简报… | intent | act | inform | "别忘了"执行提醒未压过"简报→inform"惯性（cc §7.3 原建议的"简报→act"锚例本轮按任务书改为 inform/record，未覆盖此缝隙） |
| C19 公司内网通知… | kind | news | brief | 通知→news vs 罗列→brief 未定界 |

> 修复建议（不改本轮产物）：prompt 边界定义补 3 句——「疑问句中的时间词不算截止」「'这周/本周'指已发生周期不算截止」「描述测试/标签的元文本四轴全 unknown」；kind 补「机构通知/公告→news」。若补上，预估 C07/C13/C17 的 6 个弃权缺口可清零，「该弃权时弃权·urgency」10/13 → 13/13 达标。

## 6. 纪律核对

- 只改 `labelProducer.js`：+2 条 intent 锚例（inform「气象台预报本周末有中雨」、record「记住小张的工位在六楼东侧」，均改写新句、不抄评估集原句）+ `produceLabels` 默认温度 0.2 → **0**
- 未动：AXES、contract、classify/index.js、GT 原文件（labels-done.json / labels-done-v2.json）
- 单测：`node --test lib/labelProducer.test.mjs` 7/7 通过
- git：仅 labelProducer.js 一个文件入库（本报告及 C:\todaycap 评估产物不随产品仓提交）

## 7. 产物清单

| 产物 | 说明 |
|---|---|
| `C:\todaycap\label-manual.md` | 标注手册（四轴每值定义+正反例+总则+争议附录） |
| `C:\todaycap\labels-dsh-v3.json` | DSH 路人工标注（GT，含逐格依据） |
| `C:\todaycap\labels-model2-v3.json` | model2 路（deepseek-reasoner）独立标注 |
| `C:\todaycap\label-disagreements.md` | 两路不一致清单 + 一致率 |
| `C:\todaycap\label-scorer-v3.mjs` | 三指标评分器（含 `--selftest`） |
| `C:\todaycap\label-temp0-3runs.json` / `label-temp0-score.json` | temp0×3 多数票与计分明细 |
| `C:\todaycap\label-model2-runner.mjs` / `label-compare-v3.mjs` / `label-temp0-runner.mjs` | 可复跑脚本 |
| 产品仓 | labelProducer.js（锚例 + temp0）已提交 |
