# 判断层 / 分类层离线评估集 + 对照 runner（round5 骨架 + P0-3 盲测封存）

> 位置：`server/tomorrow/evals/` · 冻结版本：v1（2026-12-04 创建；2026-12-05 P0-3 抽出盲测 holdout）
> 目的：建一套**与实现解耦的独立评估集 + 基线/候选对照能力**，替代继续只用合成单元测试评价“是否懂用户”。真机反馈到位后复核标签并升 v2。
> P0-3 新增：**盲测 holdout**（12 judge + 14 classify 密封封存，发布前单跑一次）+ **`--baseline` 跨版本 diff 门禁**（regressions=0、背离即失败）。

## 0. 这是什么、不是什么

- **是**：判断层（judge4 四态裁决 + 理由码）与分类层（4 轴标签 + 路由契约）的离线评估数据、可重复 runner、冻结的基线报告、**密封盲测 holdout** 与跨版本 diff 门禁。
- **不是**：真实用户语料；不是模型能力证明；不是“准确率”的对外口径；不接生产裁决、不写业务数据、不执行任何动作。
- **标签性质**：round5 DSH 按契约与文本语义独立标注的**种子标签**。文本为虚构/合成的真实语感样本；真机反馈后必须复核、升版，不能把本集数字当“懂用户”的结论。
- **盲测口径**：开发集（30+34）日常调参可见；盲测 holdout（12+14）密封封存、只许发布前单跑一次，跑后永久标记。**盲测不参与日常调参**，开发集数字再好也不等于“未见数据效果”。

## 1. 文件

| 文件 | 作用 |
| --- | --- |
| `judge-eval-set.json` | 判断层**开发集 30 例**（原 42 例中 12 例已抽入盲测 holdout）：任务/事件文本 + `item` 四输入 + `params` + 人工 `expectedImportance` + 期望 `verdict/code/category` |
| `classify-eval-set.json` | 分类层**开发集 34 例**（原 48 例中 14 例已抽入盲测 holdout）：material 26 + contract 8 |
| `holdout-eval-set.json` | **密封盲测 holdout**：12 judge + 14 classify（material 8 + contract 6），带 `seal.sha256` 与单跑政策；日常 runner 不读、不跑 |
| `holdout-baseline-report.json` | 盲测在 **master 87d62a7 基线实现**下的冻结快照（封存时生成，与盲测文件哈希绑定）——发布前背离检查的对照物 |
| `holdout-state.json` | 盲测单跑标记：`completed=false` 时才能跑；跑一次后 `completed=true`，再跑被拒绝 |
| `runner.mjs` | 离线 runner：读开发集 JSON → 跑当前 `judge4`/`importanceOf`/`classifyItem`/`routeClassification` → 准确率/每类/混淆矩阵/错例/基线-候选对照；支持 `--baseline` 跨版本 diff 与 `--holdout` 盲测单跑 |
| `baseline-report.json` | 开发集当前实现的**冻结基线记录**（含数据集 SHA-256、各模式准确率、每类指标、混淆矩阵、错例清单、逐条 caseRecords） |
| `../evals.test.mjs` | 验收测试：格式/覆盖/标签自洽/冻结哈希/逐字节复现基线/指标自洽/候选注入/CLI/反例 + 盲测密封/单跑/diff 内核 + **CI 门禁段**（`--baseline` regressions=0、背离即失败、盲测密封与单跑标记一致性） |
| `holdout-report.json` | 发布时盲测单跑**生成物**（不提交；跑一次后状态文件锁定） |

## 2. 快速开始

```powershell
# 打印开发集完整报告（JSON，无需任何 env 开关；零模型、零网络、零生产 store；不含盲测样本）
node server/tomorrow/evals/runner.mjs

# 生成/刷新开发集基线文件（已存在时需 --force，防止静默覆盖）
node server/tomorrow/evals/runner.mjs --out server/tomorrow/evals/baseline-report.json --force

# 跨版本 diff 门禁（CI 用）：对照冻结基线，regressions>0 或 divergences>0 即非零退出
node server/tomorrow/evals/runner.mjs --baseline server/tomorrow/evals/baseline-report.json

# 发布前盲测单跑（只许一次）：校验密封 → 跑 → 与 holdout-baseline-report.json 背离检查 → 永久标记
node server/tomorrow/evals/runner.mjs --holdout

# 跑评估集自身验收 + 门禁（同一文件，门禁段见 §8）
node --test server/tomorrow/evals.test.mjs
```

## 3. judge-eval-set（判断层）

### 3.1 字段

```jsonc
{
  "id": "je-018",
  "kind": "task",                  // task=用户自有任务（rel 恒 core）/ event=外部信息（rel mid/low）
  "text": "麻烦把那份资料整理一下，我这边不催",
  "item": { "imp": "low", "cap": "mid", "ctx": ["工作"], "rel": "core" },
  "params": { "capacity": "tight", "context": "work", "relation": "core", "timing": "yes" },
  "expectedImportance": "unknown", // 人工语义重要度：important / not_important / unknown
  "expected": { "verdict": "keep", "code": "ALL_FIT", "category": "all_fit", "reasonGroup": null },
  "why": "…"                       // 标注理由（供复核，不参与跑分）
}
```

- `item`/`params` 是 INPUT-MAP 规定的 judge4 输入（条目标签 + 用户此刻四参数）；`text` 同时供 tristate 模式抽取重要度语义特征。
- `expected` 必须由 **INPUT-MAP rev4 分支真值表**从 `(item, params, expectedImportance)` 推出：①关系超出→drop ②时机不行→defer ③容量超出：important→reform/其余→defer ④情境不符：important→reform/其余→defer ⑤容量紧但未超出：not_important→reform、important/unknown→keep ⑥时机可延后：not_important→reform、important/unknown→keep ⑦其余→keep。
- `item.imp` 代表**上游规则标签**而非语义真值：`high` 才会被 legacy 模式当 important；unknown 边界样本因此天然暴露“legacy 没有第三态”。
- `reasonGroup` 必须与 `judge/reasons/catalog.js` 的分组一致（前端“今天没说的”分堆口径）。

### 3.2 覆盖（开发集 30 例；另有 12 例密封在 holdout）

4 种 verdict（keep 10 / reform 5 / defer 10 / drop 5）、3 种重要度（important 10 / not_important 8 / unknown 12）、9 个 judge4 理由码、5 个理由类别、task 22 / event 8，并显式覆盖**分支优先级**（关系>时机>容量>情境>紧>可延后）与 unknown 边界（否定/第三方转述/自相矛盾/无依据）。P0-3 抽出的 12 例（je-001/006/009/011/013/017/018/019/023/025/028/034）覆盖 keep 6/reform 2/defer 3/drop 1 与三种重要度，进入盲测 holdout。

### 3.3 两种模式（同一实现、两种语义）

| 模式 | 开关 | importance 语义 | runner 中的角色 |
| --- | --- | --- | --- |
| `legacy` | 默认（`JUDGE_IMPORTANCE_V2` 未开） | `imp==='high'`→important，其余→not_important（无第三态） | **baseline**（当前生产默认） |
| `tristate` | `JUDGE_IMPORTANCE_V2=1`（INPUT-MAP rev4 采用模式） | `importanceFeature(text)`：有依据才落 important/not_important，否定/转述/冲突→unknown | **candidate**（显式采用候选） |

### 3.4 当前基线（见 `baseline-report.json`，开发集 30 例）

| 指标 | legacy(baseline) | tristate(candidate) |
| --- | --- | --- |
| verdict 准确率 | 27/30 = 90.0% | 30/30 = 100% |
| 理由码 / 理由类别准确率 | 27/30 / 27/30 | 30/30 / 30/30 |
| 重要度准确率 | 18/30 = 60.0% | 30/30 |
| 错例数 | 12（3 条 verdict 错 + 9 条仅重要度错） | 0 |

- candidate 相对 baseline：**improvements 3 / regressions 0**，3 条全是留在开发集的 unknown 边界（je-024/029/030）：legacy 把 unknown 折成 not_important，在“容量紧/可延后”分支误 reform；tristate 保持 keep。（je-018/025/028 三条同构样本已进入盲测 holdout，日常调参不可见。）
- 解读边界：tristate 100% ≠“judge4 懂用户”。本集文本按契约词义构造得足够明确，100% 只证明**rev4 真值表与 unknown 传播在种子集上自洽**；legacy 90% 也只说明“缺第三态在 unknown 边界上的可见代价”。盲测 holdout 的 legacy 基线同样是 9/12（3 条 verdict 错 + 1 条仅重要度错），见 `holdout-baseline-report.json`。

## 4. classify-eval-set（分类层）

### 4.1 两块样本，两种问法

| block | 内容 | 基线口径 |
| --- | --- | --- |
| `material`（开发集 26） | 真实语感的文本 + 人工 4 轴真值（5 域×8 类型×4 意图×4 紧迫每值至少 1 例；含 unknown 轴） | `text_only`：当前 classify 只收到 `{text}`（无文本推断 → 各轴 unknown） |
| `contract`（开发集 8） | 给定 `input`（structured labels / P5 tags 混合）后的**确定性契约期望** + 路由期望 | `supplied`：走旁路真实入口 `classifyItem(input)` + `routeClassification` |

> P0-3 抽出 material 8 例 + contract 6 例进入盲测 holdout（`holdout-eval-set.json`）：开发集保持全轴覆盖，盲测持有跨域判别样本与 6 类契约语义（act+now / decide / P5 不冒充时间 / 显式 unknown 不被吞 / P5 personal / structured 优先）。

- `material` 判真值只看材料语义：域=内容归属、类型=内容形态、意图=用户想要的动作、紧迫=材料时间窗（now/today/week/later，无证据 unknown）。
- `contract` 按 CLASSIFY-MAP §三/§4.1 推导：任一轴缺依据→unknown；unknown 轴→`pending_confirmation` fail-closed；P5 的 low/normal/high 一律 unknown（仅 now→now）、P5 kind 恒 unknown；显式 unknown 不得被 P5 值吞掉；structured 显式标签优先于 P5；未定义组合（如 inform+brief）→待确认。

### 4.2 当前基线（开发集 34 例）

| 指标 | 数字 |
| --- | --- |
| material exact match（4 轴全对） | 1/26 = 3.8%（唯一全对样本是四轴皆 unknown 的“不猜”样本） |
| material 轴级准确率 | 12/104 = 11.5%（域 2/26、类型 4/26、意图 1/26、紧迫 5/26） |
| contract 标签 exact / 轴级 | 8/8 / 32/32 = 100% |
| contract 路由 | 8/8 = 100% |

- material 极低是**能力缺口**而非实现 bug：当前 `classifyItem` 是标签校验/映射器，没有 text→4 轴推断。这正是未来“文本标签器/模型”候选要对照的基线。
- contract 100% 说明当前旁路与契约一致（unknown 不猜、P5 不冒充时间、路由 fail-closed）。盲测 holdout 中 contract 6/6 同口径（见 `holdout-baseline-report.json`）。

## 5. runner 指标口径

- **总准确率**：judge 按 verdict；classify material 按轴级/全对，contract 按轴级 + 路由。
- **每类准确率**：每类 `support/predicted/correct/recall/precision` + 完整混淆矩阵（expected→predicted，含零计数以固定形状）。
- **错例清单**：每条含期望/实际、四个不匹配维度（`mismatched.verdict/code/category/importance`）、`diagnosis`（`legacy_has_no_third_state` / `importance_extraction_mismatch` / `verdict_branch_mismatch` / `reason_category_mismatch`）与 `why`。
- **unknown 计分**：unknown 是**合法标签**而非错误；material 中 predicted=unknown 只在 expected=unknown 时计对，不把“全 unknown”包装成高准确率。judge 的 legacy 错例中，verdict 对的 9 条只记重要度偏差，不与 verdict 错误混算（准确率按各自维度）。
- **确定性**：报告固定 `generatedAt`（`2026-12-05T00:00:00.000Z`）与固定序列化，相同数据集+实现必须逐字节一致；`baseline-report.json` 与 `holdout-baseline-report.json` 被测试逐字节复现，实现或标签变动都会红。
- **逐条记录**：报告内嵌 `caseRecords`（每条 expected/actual/mismatched），供 `--baseline` 跨版本 diff 与盲测背离检查逐条归因（错误集只含错例，无法反推全量正确性）。

## 6. 如何加样本（必须走冻结流程）

1. **选题**：先补覆盖缺口或真实用户边界（不是从实现输出反推）；在 `why` 写清人工判定理由。
2. **judge**：写 `text/item/params`，人工定 `expectedImportance`，再按 §3.1 真值表**手工推出** `expected`；必须过测试里的独立真值表校验（禁止照抄 `judge4` 输出）。
3. **classify**：material 人工定 4 轴；contract 人工定 `input/expected/expectedRoute`，路由必须与 CLASSIFY-MAP 表自洽（测试用独立 `contractRoute` 校验）。
4. **跑**：`node server/tomorrow/evals/runner.mjs` 看新样本是基线错例还是候选错例；**只用于理解，不得据此调参后再把同一样本当留出验证**。
5. **冻结**：review 标签后跑 `node --test server/tomorrow/evals.test.mjs`；会有两类“故意红”：基线报告不匹配（按新数据集重新生成）或覆盖/条数断言不匹配（更新测试中的冻结数字）。**必须人工 review 后**才 `--out … --force` 刷新 `baseline-report.json`；`sha256` 随之更新。每次标签变更视为数据集升版（建议新建 v2 文件，保留 v1 冻结）。
6. **盲测禁改**：`holdout-eval-set.json` **任何情况下不得改标签、改政策、增删样本**；改了就必须重建 `seal.sha256` 并视为**新盲测**（旧盲测作废、重新单跑标记）。盲测样本一旦在开发中见过结果，即被“污染”，必须抽出新样本重新密封，不得继续当作盲测。

## 7. 基线 / 候选 / 跨版本对照口径

**允许**：

```powershell
# 候选模块导出同名函数（judge4 / importanceOf / classifyItem / routeClassification 任一可覆盖）
node server/tomorrow/evals/runner.mjs --candidate ../path/to/candidate.mjs

# 跨版本 diff 门禁（CI）：对照冻结基线，输出改善/退步/背离三张清单；regressions>0 或 divergences>0 → 非零退出
node server/tomorrow/evals/runner.mjs --baseline server/tomorrow/evals/baseline-report.json
```

- 候选契约：导出 `judge4(item, params, options)` 返回 `{verdict, code, importance}`；或 `classifyItem(input)` / `routeClassification(labels)`。缺省函数沿用当前实现（便于只替换一层）。
- 对照必须**同一数据集版本**（同 `sha256`）+ 同一 runner + 同一固定时钟；报告看 `comparison.improvements/regressions/verdictChanges` 与每类召回变化，而不是只看总准确率。
- 建议流程：先跑 baseline 快照 → 候选分支跑同集 → 保存候选报告 → diff 错例清单 → 归因（契约不符 / 抽取缺口 / 标签待复核）。
- 若候选改变了标签语义（例如新增轴取值），**必须新建评估集版本**，不得在 v1 上改 `expected` 迎合候选。
- `--baseline` diff 口径：**改善** = 基线错→当前对；**退步** = 基线对→当前错；**背离** = 数据集漂移（sha256 变化）/ 样本增删 / 期望标签被改 / 报告不可比。数据集漂移时禁止逐条对照（不产出误导性清单），只报背离。门禁：`regressions=0` 且 `divergences=0`，**背离即失败**。

**禁止**：

- 不得跨数据集版本比较准确率；不得只汇报总准确率而隐藏 unknown/错例。
- 不得用本集调参后宣称“未见数据效果”；开发集是校准集，独立效果只能由盲测 holdout 单跑给出（且只许一次）。
- 不得把 label 校验器（当前 classify）的 contract 100% 当作“分类能力已具备”。
- 不得为让门禁变绿而改 `expected` 标签、改冻结基线哈希、或删减错例；门禁红了就修实现或人工升版数据集。

## 8. 盲测 holdout 与发布流程（P0-3）

- **密封**：`holdout-eval-set.json` 内含 `seal.sha256`（覆盖除 seal 外的全部内容）；`holdout-baseline-report.json` 是 **master 87d62a7 基线实现**在封存时刻的逐字节快照，其 `seal.sha256` 与盲测文件哈希绑定。任何一方被改，单跑都会被拒绝、门禁都会红。
- **单跑**：`node server/tomorrow/evals/runner.mjs --holdout` 流程：①校验密封 → ②检查 `holdout-state.json`（`completed=true` 即拒绝）→ ③用当前实现跑 12+14 例 → ④与 `holdout-baseline-report.json` 做 diff（改善/退步/背离）→ ⑤写 `holdout-report.json` → ⑥把状态标记为 `completed=true`。**跑过一次后永远拒绝重跑**：不能边优化边反复看同一盲测；需要新盲测就重新抽取、重新密封、重置状态。
- **背离检查**：发布前的 diff 若出现 regressions 或 divergences（实现行为相对 87d62a7 基线漂移、或文件被篡改），`--holdout` 非零退出，**不得发布**，须人工归因后再定。
- **门禁接线**：`node --test server/tomorrow/evals.test.mjs` 的“gate”段覆盖“开发集 `--baseline` regressions=0 + 背离即失败 + 盲测密封/单跑标记一致”。该文件已列入仓库 `p5TestFiles`（pre-commit 会跑）；如需挂到其他 CI，跑同一条命令即可，无需改 runner。

## 9. 局限与诚实声明

- 无真实用户语料、无真机反馈；标签是种子标注，可能系统性偏向我方契约语义；**盲测 holdout 同样出自这批合成种子**，只是密封+单跑+不参与日常调参，不能替代真机反馈后的新留出集。
- 盲测防的是**工作流污染**（反复看同一批答案再调参），不是信息论意义上的“不可见”：标签仍在仓库里，靠密封防篡改 + 单跑标记防重复查看 + 门禁防漂移三层约束。
- judge 集只覆盖 `judge4` 引擎层；decide 产品层的 REL_TOO_FAR→defer 重映射、A5 状态来源约束、禁提/屏蔽门禁、排序与投递九态**不在本集**（需要独立集）。
- classify 集只验证 4 轴与路由提案；不验证模型标注质量、不验证真实触发率。
- 当前所有样本与标签均为虚构/合成文本，不含真实个人信息。
