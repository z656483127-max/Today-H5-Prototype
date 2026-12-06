# 两路标注比对（v3 · 只此一轮）

- 比对对象：DSH 路 `C:/todaycap/labels-dsh-v3.json` vs model2 路 `C:/todaycap/labels-model2-v3.json`（deepseek-reasoner，按同一手册独立标注）
- 比对时间：2026-12-06T15:56:57.801Z
- 每轴格子数：20（C01–C20）

## 1. 一致率（按轴）

| 轴 | 一致格 | 总数 | 一致率 | 判定 |
|---|---|---|---|---|
| domain | 20 | 20 | 100.0% | ≥80% → 规则可复现 ✅ |
| kind | 18 | 20 | 90.0% | ≥80% → 规则可复现 ✅ |
| intent | 20 | 20 | 100.0% | ≥80% → 规则可复现 ✅ |
| urgency | 20 | 20 | 100.0% | ≥80% → 规则可复现 ✅ |

## 2. 不一致格子清单（交 cc 裁定）

| 格 | 轴 | DSH 标 | model2 标 | 原文依据 |
|---|---|---|---|---|
| C07 | kind | market | unknown | 现在要不要把那只基金卖掉？ —— DSH 依据：基金买卖属金融行情 → market |
| C11 | kind | task | memory | 记一下，这周五要交水电费 —— DSH 依据：「要交水电费」是待办事项 → task |

合计 2 个不一致格子（C07·kind、C11·kind）。

## 3. 结论

- 无一致率 <80% 的轴：手册规则在两路独立标注间可复现。
- 不一致格子集中原因：C07·kind（market vs unknown）；C11·kind（task vs memory）。
