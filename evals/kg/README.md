# evals/kg · 知识图谱基准测试集（Today 标准）

对齐 `C:/todaycap/kg-today-standard.md`（S1–S10）与 `docs/plan/INFOFLOW-FIX-REPORT-20261209.md` §八 已知限制。
本目录**只放测试集与跑分器**，不改产品代码；跑分只写 `os.tmpdir()` 隔离目录与 `C:/todaycap/kg-bench/`。

## 文件

| 文件 | 作用 |
|---|---|
| `cases.json` | 57 例，G1–G8 八组（多轮对话 → 关系抽取 → 验收）。schema `today-kg-eval-cases.v1`，风格对齐 `evals/memory/cases.json` |
| `run-kg-eval.mjs` | 跑分器：离线纯函数（tier A）+ 可选真模型（tier B，G1）。直接 import 生产模块，不启服务 |
| 产物 | `C:/todaycap/kg-bench/kg-eval-<mode>-<ts>.json`；首跑稳定副本 `kg-eval-first-run-{offline,real}.json` |

## 跑法

```bash
# tier A：确定性，不调模型，0 成本（每次合并前可跑）
node evals/kg/run-kg-eval.mjs

# tier B：G1 关系识别走真模型（生产同 maintenancePrompt / parseMaintenance）
# 不要加 --env-file=.env.local：那份 env 里有 TOMORROW_AUTHN_ENABLED=1，跑分器的 x-p5-session
# 伪造会话会被真 authn 拒（关系页 route 401）；--real 会自动从 .env.local 只挑 DEEPSEEK_* 键。
node evals/kg/run-kg-eval.mjs --real

# 单组/单例
node evals/kg/run-kg-eval.mjs --only=G7
node evals/kg/run-kg-eval.mjs --only=kg-g5-01
```

`--out-dir=` 改产物目录；`--cases=` 换测试集文件。需要 Node ≥22.15（`module.registerHooks`，
用于直接调用 `app/api/tomorrow/relations/route.js` 拿到与线上同形状的 `persons/muse/groups`）。

## 两组口径（不要混）

- **tier A（默认，offline）**：模型车道 = `cases.json` 的 `golden` LLM JSON（喂生产同一
  `parseRelationsDetailed`），测的是**解析/实体校验/合并/存储/更新/删除/1 跳/溯源链路**；
  **不代表模型抽取质量**。
- **tier B（--real）**：G1 用例改调生产 `memory_steward.maintain` 提示词 + `parseMaintenance`，
  测**真模型抽取质量**（花钱，发布前跑）。其余组仍用 tier A 的种子/golden。

## 判分

- `PASS`：该 case 全部断言通过；`FAIL`：有断言失败（按 `knownGap` 归因，不静默）。
- `XFAIL`：用例里显式登记的已知缺陷（`xfail` / `informational` / `knownGap`），**不计入该组分母**；
  若它反而通过记 `XPASS`（提示标准/实现有变化，需复核）。
- `SKIP`：不执行的用例（如注销 purge 属破坏性、live 文件不存在、事件层不可用），报告里列出原因。
- 总评 = G1–G8 通过率等权平均（XFAIL/SKIP 不计分母）；另按 `kg-today-standard.md` §5.5 发布门槛判
  「≥80 且无 P0 FAIL」。

## 测试集设计

| 组 | 对应标准 | 例数 | 覆盖 |
|---|---|---|---|
| G1 关系识别 | S2 | 15 | 老婆/女儿/室友/医生/爸爸+哥/老公/同事/张总、公众人物/他人家属/假设/泛指不记、闸门限制（R-01） |
| G2 多称呼合并 | S3 | 6 | 王丽↔老婆、我妈↔妈妈、泛称不桥、不同名不并、同名不同人（xfail） |
| G3 更新 | S4（+S5 更新语义） | 4 | 叫法历史+来源不覆盖、幂等 strength+1、规则边累加、换伴侣旧关系失效（L2 时效已实现） |
| G4 时效/版本 | S5 | 5 | supersede 不注入旧值、validFrom 语义（G-06 已修）、truncated 诚实、删后不复活（xfail） |
| G5 删除 | S6 | 6 | 删 fact→关系 suppressed（G-08 已修）、关系页删除、幂等 404、别提→关系抑制（已修）、导出、purge（SKIP） |
| G6 降噪/隔离 | S9 | 7 | 校验器 33 例、Rust/客户拒绝留痕、test-actor、模型输出同校验、存量清洗、owner 隔离 |
| G7 1 跳内联 | S8 | 8 | 4 条黄金问句（老婆/女儿/老公/我妈）、无图谱基线、事件只 factId、R1b≤3、非整段内联 |
| G8 可溯源 | S7 / S1 | 6 | muse/persons 字段、edgeId↔groups、来源不覆盖、人物卡六项、三态纠正、边→factId（xfail） |

## 纪律

- 不写 live：全部 seed 在临时 `STORE_DATA_DIR` / `TOMORROW_RELATIONS_PATH` 隔离目录。
- 真模型只发生产「记忆维护」提示词，不写线上数据；产物只保 relation JSON 与 factId 级 trace。
- 公网 beta05 真机不在本跑分器内（会写测试数据）；如需走 `beta01–03` 隔离账号，按
  `C:/todaycap/kg-today-standard.md` §5.3 另跑，且复核 `python 3803` 部署版本后再引用。
