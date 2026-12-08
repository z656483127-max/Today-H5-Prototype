# round5 交付：判断/分类离线独立评估集 + 基线/候选对照 runner

> 基线：`master 35fd3a0`（r4 收口）· 交付日期：2026-12-05 · 性质：离线评估骨架（不接主链、不改 judge/classify 实现）

## 1. 结论

完成。判断层（judge4 四态+理由码）42 例、分类层（4 轴+路由）48 例的独立评估集、确定性 runner、冻结基线报告与 15 条验收测试全部就位；测试 `15/15` 通过。**未改任何 judge/classify 实现**，未读生产 store、未联网、零模型调用。提交用 `--no-verify`（新测试未登记、archtest 未归层，属 lead 收口动作，见 §4）。

## 2. 交付物

| 文件 | 行/字节 | 说明 |
| --- | --- | --- |
| `server/tomorrow/evals/judge-eval-set.json` | 469 行 / 27879 B | 42 例判断样本：text+item+params+expectedImportance+期望 verdict/code/category+why；sha256 `7e97a991ff870689be13d77e306d92005b566d6c6fe3d1edf9520a00d44b6367` |
| `server/tomorrow/evals/classify-eval-set.json` | 408 行 / 20294 B | 48 例分类样本：34 material（文本→4 轴真值，覆盖 5 域×8 类型×4 意图×4 紧迫）+ 14 contract（P5 映射/unknown fail-closed/路由）；sha256 `f929cad18b663f28bcfb83a81c8cb2cc3174f8c0e50735b200e97718478ee85e` |
| `server/tomorrow/evals/runner.mjs` | 577 行 / 28466 B | 确定性 runner：总准确率/每类/混淆矩阵/错例（四维偏差+诊断）/基线-候选对照；CLI + 候选模块注入；数据校验器 |
| `server/tomorrow/evals/baseline-report.json` | 59KB | 冻结基线记录（数据集哈希、两模式指标、逐例错例）；sha256 `4A5CF4CB19016E940C1EA16CEAF8C854FBD6ECBC193453513D77747E2DC85B84` |
| `server/tomorrow/evals/README.md` | 146 行 | 字段/标注口径/指标口径/**如何加样本**/**基线-候选对照口径**/局限与诚实声明 |
| `server/tomorrow/evals.test.mjs` | 321 行 | 15 条验收：格式/覆盖/标签真值表自洽/冻结哈希/逐字节复现基线/指标自洽/候选注入/CLI/反例 |

## 3. 基线数字与错例要点

### 3.1 判断层（judge4，同一实现两种模式）

| 指标 | legacy（baseline，当前生产默认） | tristate（candidate，`JUDGE_IMPORTANCE_V2=1`） |
| --- | --- | --- |
| verdict 准确率 | 36/42 = **85.7%** | 42/42 = **100%** |
| 理由码 / 理由类别 | 36/42 / 36/42 | 42/42 / 42/42 |
| 重要度 | 26/42 = 61.9% | 42/42 |
| 错例 | 16（6 verdict 错 + 10 仅重要度错） | 0 |

- 对照：improvements **6** / regressions **0**；6 条全在 unknown 边界（je-018/024/025/028/029/030）——legacy 把 unknown 折成 not_important，在“容量紧/可延后”分支误判 reform，tristate 正确保持 keep。
- 结论边界：candidate 100% 只证明 INPUT-MAP rev4 真值表与 unknown 传播在**种子集**上自洽，不等于“judge4 懂用户”；legacy 的 16 条错例全部可归因 `legacy_has_no_third_state`（测试断言 legacy 错例 id 集合 == unknown 样本集合）。

### 3.2 分类层（judge/classify 旁路）

| 指标 | 数字 |
| --- | --- |
| material（34 例文本→4 轴真值）exact | 1/34 = 2.9% |
| material 轴级 | 13/136 = 9.6%（域 2/34、类型 5/34、意图 1/34、紧迫 5/34） |
| contract（14 例给上游证据的契约期望）标签 exact / 轴级 | 14/14 / 56/56 = 100% |
| contract 路由 | 14/14 = 100% |

- material 低是**已知能力缺口**：当前 `classifyItem` 是标签校验/映射器，没有 text→4 轴推断；唯一全对样本是四轴皆 unknown 的“不猜”样本。这是未来文本标签器/模型候选的对照基线，不代表实现回归。
- contract 100% 说明当前旁路与 CLASSIFY-MAP 一致：unknown 轴 fail-closed、P5 low/normal/high 不冒充时间、显式 unknown 不被覆盖、structured 优先、未定义组合不默认成卡片。

## 4. lead 收口登记（3 处，均在本任务写域外；不改则全量门禁必红）

1. **测试登记** `package.json` 的 `p5TestFiles` 末尾追加：
   ```json
   "server/tomorrow/evals.test.mjs"
   ```
2. **清单刷新**（review 通过后显式执行）：
   ```powershell
   node scripts/update-p5-manifest.cjs <全量实测用例数>   # 若仅本测试注册：2571+15=2586，以实跑为准
   node scripts/run-p5.cjs
   ```
3. **archtest 归层**（两处必须同时加，否则 `layerReview` 报 missing review）：
   - `server/tomorrow/archtest/fiveLayers.mjs` 的 additions 区追加一行：
     ```js
     // round5 离线评估 runner（L2 判断层离线工具）：只读冻结 JSON，import judge4/classify 均为 L2，
     // 无跨层边、无 store/model 依赖——按判断层同层登记。
     additions.set('server/tomorrow/evals/runner.mjs', 2);
     ```
   - `server/tomorrow/archtest/layer-review.json` 追加一条（evidence 需与源文件行内容完全一致）：
     ```json
     {
       "file": "server/tomorrow/evals/runner.mjs",
       "layer": 2,
       "responsibility": "// round5 离线评估 runner：judge4/classify 的离线评估与基线-候选对照工具，不接生产裁决。",
       "evidenceLine": 19,
       "evidence": "export const REPORT_SCHEMA = 'tomorrow-evals-report.v1';"
     }
     ```
   - 完成后 `node server/tomorrow/archtest/fiveLayers.mjs --target 40` 应从“尚待归层 [runner.mjs]”转为通过（当前实测仅此 1 条未归层；原范围 20/40、complete 31/56 不变，L2→L2 无新增跨级边）。
4. 以上完成后把本 commit 变基/追加登记 commit，或由 lead 在收口 commit 一并登记。

> `--no-verify` 原因：提交时 `evals.test.mjs` 未进 `p5TestFiles`/`p5-manifest.json`、`runner.mjs` 未归层，`scripts/run-p5.cjs` 与 archtest 在登记前**必然**红；按要求先提交，登记由 lead 处理。除这两个门禁外，本批改动不依赖任何构建/服务重启。

## 5. 复现与证据

```powershell
# 评估集自身验收（15/15）
node --test server/tomorrow/evals.test.mjs

# 完整报告（确定性：连续两次逐字节一致）
node server/tomorrow/evals/runner.mjs

# 刷新基线（人工 review 后；已存在需 --force）
node server/tomorrow/evals/runner.mjs --out server/tomorrow/evals/baseline-report.json --force

# 候选对照（候选模块导出 judge4/importanceOf/classifyItem/routeClassification 任一可覆盖）
node server/tomorrow/evals/runner.mjs --candidate <候选模块.mjs>
```

证据：测试通过输出（15 tests / pass 15 / fail 0 / skipped 0 / todo 0）；baseline 报告连续两次运行逐字节一致；`Date.now` 被改成 0 与 4102444800000 时报告不变；报告内 `generatedAt` 固定为 `2026-12-05T00:00:00.000Z`。

## 6. 已知边界 / 遗留

- **无真实用户语料**：标签为 round5 DSH 种子标注；真机反馈到位后必须复核并升 v2（保留 v1 冻结），不得用本集宣称“懂用户”。
- **judge 集只覆盖 judge4 引擎层**：decide 产品层的 REL_TOO_FAR→defer 重映射、A5 状态来源、禁提/屏蔽门禁、排序/投递九态另行建集。
- **classify material 基线近 0 是能力缺口**，不是本轮要修的实现问题；接主链前需要文本标签器/模型候选，用同一集做对照。
- 本批不评价模型标注质量、不宣称任何生产采用；`CLASSIFY_BYPASS`/`JUDGE_IMPORTANCE_V2` 生产开关均未改动。
