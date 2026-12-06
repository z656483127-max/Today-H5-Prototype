# labelProducer 标注与评估物证（evals/labels/）

> 2026-12-07（P1-6）入库。本目录是 labelProducer（`server/tomorrow/judge/classify/labelProducer.js`）四轴标签体系的**标注手册、两路独立标注、比对与最终评估**的物证归档。
> 文件从取证区 `C:\todaycap\` 原样复制（SHA-256 逐文件核对一致），**内容未改一字**；文件内部引用的 `C:\todaycap\` 路径是当时的执行环境，不是本仓库路径。
> 只做归档与复跑说明：本目录不新增代码逻辑、不修改 labelProducer。

## 1. 文件清单与关系

| 文件 | 是什么 | 在链条中的位置 |
| --- | --- | --- |
| `label-manual.md` | 标注手册：四轴（domain/kind/intent/urgency）每值「定义 + 正例 + 反例」+ 总则 5 条 + 争议附录 5 条 | **入口**：DSH 路与 model2 路共用的唯一标注依据 |
| `labels-dsh-v3.json` | DSH 路人工标注（C01–C20，每格带 `basis` 依据），本轮评估的 **GT** | 第一路独立标注（按手册逐格人工打标） |
| `labels-model2-v3.json` | model2 路（deepseek-reasoner，temperature 0，20/20 ok）独立标注 | 第二路独立标注（同一手册、不互看结果） |
| `label-disagreements.md` | 两路比对：按轴一致率 + 不一致格子清单（C07·kind、C11·kind） | 由两个 JSON 逐格比对得出（可离线复算，见 §2.1） |
| `label-eval-v3.md` | v3 评估报告：两路一致率 + temp0×3 三指标初评（整体未达标，遗留 8 格与修复建议） | 上一轮评估记录（说明 v4 修了什么） |
| `label-eval-final.md` | v4 终评报告：8 格全部清零、三指标全达标（overall=true）、temp0×3 一致率四轴 100% | **最终结论**（评估对象是 v4；见 §3 关于 v5 的说明） |
| `cc-holdout.mjs` | cc 独立留出集复核脚本（15 句全新，基线 09c0fc9 时随主仓提交，非本次复制） | 与上述 6 件互相印证：留出集 31/32 = 96.9% |

**链条**：手册 → 两路独立标注（DSH 人工 / model2 模型）→ 比对（一致率 + 分歧交 cc 裁定）→ 评分器三指标（GT=DSH 路）→ v3 报告（未达标，列遗留 8 格）→ 修复 prompt → v4 终评（全达标）→ v5 孪生锚例修复（见 §3）→ cc 留出集复核。

## 2. 复跑方法

### 2.1 两路比对（纯离线，不需要模型/密钥）

两个标注 JSON 自带 C01–C20 原文与四轴标签，比对可直接复算（口径：每轴 20 格，一致率 ≥80% 即"规则可复现"）：

```bash
node -e "const fs=require('fs');const A=JSON.parse(fs.readFileSync('evals/labels/labels-dsh-v3.json','utf8'));const B=JSON.parse(fs.readFileSync('evals/labels/labels-model2-v3.json','utf8'));const axes=['domain','kind','intent','urgency'];const byId=m=>new Map(m.items.map(i=>[i.id,i]));const a=byId(A),b=byId(B);for(const ax of axes){let same=0,diff=[];for(const [id,ia] of a){const ib=b.get(id);ia.labels[ax]===ib.labels[ax]?same++:diff.push(id+' DSH='+ia.labels[ax]+' model2='+ib.labels[ax]);}console.log(ax+': '+same+'/20, 差异: '+diff.join(' | '))}"
```

期望输出与 `label-disagreements.md` 一致：domain 20/20、kind 18/20（C07 market/unknown、C11 task/memory）、intent 20/20、urgency 20/20。（2026-12-07 入库时已实测复算一致。）

### 2.2 labelProducer 单测（离线，主仓内）

```bash
node --test lib/labelProducer.test.mjs   # 期望 7/7 通过
```

### 2.3 cc 留出集复核（真模型，需要 DEEPSEEK_API_KEY）

```bash
REAL_MODEL_ENABLED=1 DEEPSEEK_API_KEY=… node evals/labels/cc-holdout.mjs
# 期望：留出集 15 句 / 32 格：31/32 = 96.9%（唯一差异「我对芒果过敏」intent record vs inform，可争议）
```

### 2.4 场景回归开关对比（真模型）

标签开关开/关各跑一遍，对照卡片质量（口径：问题数不升、每包卡数不降）：

```bash
REAL_MODEL_ENABLED=1 DEEPSEEK_API_KEY=… node scripts/tck-scenarios.mjs                    # 关：规则标签路径
REAL_MODEL_ENABLED=1 DEEPSEEK_API_KEY=… LABEL_PRODUCER_ENABLED=1 node scripts/tck-scenarios.mjs  # 开：注入模型标签
# 基线 09c0fc9 实测：开/关均 13 卡 0 问题
```

### 2.5 temp0×3 三指标复评（真模型；脚本未随本目录归档）

v3/v4 报告的 60 次调用复评（temperature 0 ×3 遍多数票 + 三指标计分）依赖以下脚本，**原样保留在取证区 `C:\todaycap\`，本次任务范围未复制**：
`label-temp0-runner-v4.mjs`（v4 复跑脚本）、`label-scorer-v3.mjs`（三指标评分器，含 `--selftest`）、`label-model2-runner.mjs`（model2 路独立标注）、`label-compare-v3.mjs`（两路比对）。复跑需连同 `C:\todaycap\labels-done-v2.json`（C01–C20 文本来源；两个标注 JSON 的 `items[].text` 字段也自带原文，可替代）与 DeepSeek 密钥，把脚本内路径改到实际位置后按原命令运行。评分的三指标口径见 `label-eval-v3.md` §3 与 `label-eval-final.md` §0。

### 2.6 不能"复跑"的部分（诚实声明）

- 两个标注 JSON 是**记录**：DSH 路是人工逐格打标，model2 路是一次真实模型运行，重跑得到的是新记录而非同值；可复跑的是"按手册重新标注 + 比对"，不是复现字节。
- 三指标结论依赖真模型（deepseek-chat / deepseek-reasoner）与当时版本的 labelProducer，换模型/换版本需重评，不承诺数字不变。
- 评分器与复评脚本未入仓（§2.5），本目录只保证比对（§2.1）、单测（§2.2）、留出集（§2.3）、场景回归（§2.4）四项在主仓内可复跑。

## 3. 版本关系（v3 → v4 → v5，避免误读）

- 本目录 6 件归档覆盖 **v3（两路标注+比对+初评）与 v4（终评）**。
- 主仓 labelProducer 现为 **v5**（基线 09c0fc9 已合并）：v4 之后又做过一次孪生锚例修复（C05/C07/C16 孪生 + C09 组合撞车共 4 条换新句，见主仓提交 `3ae6d47` 与取证区 `C:\todaycap\label-eval-v5-twin-fix.md`，该报告不在本次复制清单内）。
- v5 的独立证据在**主仓内**可复跑：`cc-holdout.mjs`（96.9%）+ 场景回归开/关对比（§2.4）。因此「v4 终评报告 + v5 留出集复核」共同构成当前 labelProducer 的评估结论，二者对象不同，不要混为一谈。

## 4. 与部署的关系

`LABEL_PRODUCER_ENABLED` 是 labelProducer 的运行开关（默认关；开 = 模型标签只补规则为 `unknown` 的轴、最多 20 条、失败不影响生成）。内测期该开该关、怎么开、怎么回滚，见 `docs/plan/TCK-DEPLOY-CHECKLIST-20261207.md` 附 C「内测开关表」。
