# 数据地图 · 归档版（2026-12-11）：取证/规格大 JSON 移出主仓

> 线：`slim/data-archive-20261211`（worktree `C:\todaycap\wt-slim-data`）
> 基线：`master @ 53c89666c313ffbbf42ef24ad4e11856473f7ace`
> 目的：把「取证/规格原始数据」移出主仓 → 仓库只留源码 + 文档；**不改运行时代码行为、不删测试**。
> 归档根目录：`C:\todaycap\research-archive\`（仓库外，不进 git）

---

## 一、口径（改前改后同一口径，脚本 `C:\todaycap\slim-measure.mjs`）

- 排除目录：`node_modules .git .next .claude coverage dist build backups`
- **行数** = 物理行数（按换行计，末行无换行补 1）
- 「git 跟踪 JSON」= `git ls-files '*.json'`；「工作树 JSON」= 磁盘上全部 `.json`（含未跟踪的 `data/`）
- 基线（改前，master 53c8966）：

| 指标 | 值 |
|---|---:|
| 工作树 JSON 文件 / 行数 | 159 / **473,029**（≈47 万，与瘦身方案口径一致） |
| git 跟踪 JSON 文件 / 行数 | 118 / **448,147** |
| 其中 `docs/research` 下 >1000 行 JSON | 5 个 / **409,860 行**（7.55 MB） |
| 代码文件 / 代码行 | 1,564 / 222,173（口径见脚本；方案基线 1426/21.3 万为另一口径） |

---

## 二、已归档（移出主仓，不进 git）

**原目录**：`docs/research/today-spec-module/data/`（目录仍在，TSV/CSV 与 version_diff_full.json 未移动）
**新目录**：`C:\todaycap\research-archive\docs\research\today-spec-module\data\`

| # | 文件名 | 行数 | 字节 | sha256（前 16） | git blob |
|---|---|---:|---:|---|---|
| 1 | `zod_full.json` | 326,375 | 6,443,715 | `c22bba9c79930cc3` | `8b70ba1c` |
| 2 | `jsx_trees_v3.json` | 78,259 | 1,153,709 | `04908afa74038430` | `4675536a` |
| 3 | `i18n_ja.json` | 1,742 | 120,779 | `fce0b7c8634bcb81` | `11e4da93` |
| 4 | `i18n_en.json` | 1,742 | 98,863 | `e74f7c2be4ad52c6` | `2ceabd5f` |
| 5 | `i18n_zh.json` | 1,742 | 97,124 | `e46288eb77b306ae` | `62bc887e` |
| 合计 | 5 个 | **409,860** | **7,914,190** | — | — |

**新位置**（保持仓库内相对路径）：

```
C:\todaycap\research-archive\docs\research\today-spec-module\data\<同名文件>
C:\todaycap\research-archive\MANIFEST.json   # 逐文件 lines/bytes/sha256/git_blob_sha1
C:\todaycap\research-archive\README.md       # 规则/校验/回滚
```

**字节口径**：归档内容 = git blob 原样（LF）。主仓 `core.autocrlf=true`，工作树版本是 CRLF（zod_full 为 6,770,089 B，多 326,374 B），**归档不取工作树版本**；回滚时无需手工转换。

**校验**：`git hash-object <归档文件>` = 上表 git blob（已逐个验证 5/5 一致）。

---

## 三、评估过、本次不移动（只记录，便于后续 LFS 决策）

| 数据 | 行数 | 结论 |
|---|---:|---|
| `server/tomorrow/evals/baseline-report.json` | 4,201 | **保留 + 建议 LFS**：评测基线需与代码同版本；改路径要动评测脚本/测试，超出「不改行为」范围 |
| `server/tomorrow/evals/holdout-baseline-report.json` | 2,321 | 同上 |
| `server/tomorrow/evals/*-eval-set.json`（3 个，共 1,259） | 1,259 | 保留（评测集本身要版本化） |
| `scripts/eval/baseline.json` | 3,128 | **保留 + 建议 LFS**（同评测基线） |
| `data/memory-bench/*.json`（25 个） | 21,977 | **本就不进 git**（`.gitignore` 的 `data/` 已忽略），只占工作树；如要版本化再议（LFS 或 todaycap） |
| `docs/research/.../version_diff_full.json` | 380 | **不移动**（<1000 行、8.3 KB，文档直接引用） |

> LFS 前提（记录，未执行）：`git lfs install` + `.gitattributes` 增加
> `server/tomorrow/evals/*.json filter=lfs diff=lfs merge=lfs -text`、`scripts/eval/baseline*.json filter=lfs ...`；
> 注意 p5 门禁会校验 `scripts/p5-manifest.json` 里测试文件摘要，**LFS 改造要单独一线、单独验证 clone + 全量**。

---

## 四、改后行数（本分支实测）

| 指标 | 改前 | 改后 | 变化 |
|---|---:|---:|---:|
| 工作树 JSON 行数 | 473,029 | **63,169** | **−409,860（−86.6%）** |
| git 跟踪 JSON 行数 | 448,147 | **38,287** | **−409,860（−91.5%）** |
| git 跟踪 JSON 文件数 | 118 | **113** | −5 |
| git 跟踪 JSON 体积（工作树实测，MiB） | 9.31 | 1.78 | −7.53（−80.9%） |

> 体积说明：归档内容按 git blob 计 **7,914,190 B（7.55 MiB）**；工作树因 `core.autocrlf=true` 带 CRLF，实测差值与 blob 差略有出入，以行数为准。
| 代码文件 / 代码行 | 1,564 / 222,173 | 1,564 / 222,173 | **0（未改代码）** |
| >3000 行代码单文件 | 2 | 2 | 0（拆文件不在本线范围） |

> 主仓（master 工作树）要等本分支合并后才变成上面的数字；本线**不动 master**。

---

## 五、引用检查（移前 / 移后）

**移前 `git grep` 结论**：这 5 个文件**没有任何代码/测试引用**（只被文档以文件名提及，见下）。因此不存在「改指新路径」的代码面改动。

```powershell
# 移前（master）
git grep -n -E "today-spec-module[\\/]+data" -- . ':!*.json'   # → 0 命中
git grep -n -E "zod_full|jsx_trees|i18n_(zh|en|ja)\.json" -- "*.mjs" "*.js" "*.ts" "*.tsx" "*.cjs"  # → 0 命中
```

**移后校验**（本分支）：

```powershell
# 1) 旧全路径 = 0
git grep -n -E "docs/research/today-spec-module/data/[A-Za-z0-9_]+\.json" -- . ':!*.json'   # 5 个已归档文件 → 0（只剩 version_diff_full.json 的登记）
# 2) 文件确实已不在仓库
Test-Path docs/research/today-spec-module/data/zod_full.json   # → False
# 3) .gitignore 防误提交
git check-ignore -v docs/research/today-spec-module/data/zod_full.json
```

**文档处理**（标注已归档，不改证据叙述）：

| 文档 | 处理 |
|---|---|
| `docs/research/today-spec-module/data/_数据文件说明.md` | 顶部加归档说明块；5 行表格标「（已归档）」；写明新路径与 MANIFEST |
| `docs/research/today-spec-module/00_交付说明与技术交底.md` | §1.2「必给的 15 个核心数据文件」标题下加一行归档说明 |
| `docs/research/today-original-20261205/orig-00.md`、`spec-L5bcd.md`、`docs/research/today-spec-module/{01,02,11,14,92}_*.md` | **不改**：均为历史取证/规格叙述，按文件名描述「交付包」内容，不含仓库路径；改动会篡改证据文本。文件名 → 新位置见本文件第二节 |

---

## 六、回滚

```powershell
# 方式 A：文件搬回 + git add（保留历史）
Copy-Item C:\todaycap\research-archive\docs\research\today-spec-module\data\*.json `
          C:\Users\Administrator\Desktop\Today-H5-Prototype\docs\research\today-spec-module\data\
# 并按 README 删除 .gitignore 中 5 条忽略
# 方式 B：git revert <本线 commit>（文件内容与 blob 逐字节一致，revert 后工作树干净）
```

---

## 七、验证与留痕

- 全量 p5：见 `C:\todaycap\slim-data-archive.md`（4239 例 / 4238 pass / 1 平台白名单 skip / 0 fail）
- 归档完整性：`MANIFEST.json`（5/5 sha256 + blob 校验通过）
- 本线只改：5 个 JSON 删除、`.gitignore` 5 条、2 份文档注释、本文件新增；**0 行代码逻辑变更**
