# pending：已审、待升版的失败样本

- 这里**不是评测集**：`run.mjs` / `gate.mjs` / `eval.test.mjs` 都不读这个目录。
- 只放"已判定为真缺口、期望已写好、复现证据已锁定"的 case；格式同 `scripts/eval/cases.json` 的 `cases[]`，另加 `source`（draftId / week / reviewer / reason）。
- 累计 ≥5 条或满一个季度，由复核人按 `docs/plan/F10-评测回流周流程-20261211.md` §5.3 开 `cases.v2.json` 升版；v1 的 `cases.json` / `baseline.json` 保持不动。
- 噪声、期望过时、隐私样本**不要**放这里（隐私样本直接丢弃，不落任何文件）。
