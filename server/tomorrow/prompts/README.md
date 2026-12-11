# server/tomorrow/prompts —— 提示词集中管理

> 2026-12-11 提示词资产盘点。规则：**文案逐字不变，只搬家**；调用方改为 import；改动文案必须升版本
> （每个域的 `PROMPT_VERSIONS`），并在交付说明里列出受影响的评测/测试。

## 目录

| 文件 | 域 | 内容 | 主要调用方 |
| --- | --- | --- | --- |
| `persona.js` | 人设/子任务身份 | 后台执行者、主动开口影子判断、预览草案、质检兜底 | `agentTasks/executor.js`、`readModels/proactiveShadow.js`、`modelPreview.js`、`quality/precheck.js` |
| `portrait.js` | 画像/推断 | L2 行为模式、权力-鼓励-压力八格、L3 温和提醒、布局建议、分类标签 | `patternL2.js`、`powerPressure.js`、`riskL3.js`、`judge/layoutSuggestions.js`、`judge/classify/labelProducer.js` |
| `maintenance.js` | 记忆维护/抽取 | 过时、检索注、画像摘要、日记、每轮维护（关系/敏感度/复核/合并/归类）、记忆判定、抽取时间规则 | `memory/outdated.js`、`memory/gloss.js`、`memory/summary.js`、`memory/diary.js`、`memory/maintenance.js`、`memory/steward.js`、`memory/mergeCandidates.js`、`memory/relationExtract.js`、`memory/topics.js`、`memory/judgeModel.js`、`memoryExtract.js` |
| `cards.js` | 卡片 | 今日卡选题、写卡 v1/v2/v3、版式库 v2、返修提示 | `judge/cardTopics.js`、`generate/tckCard.js` |
| `files.js` | 文件产出 | 会议纪要/周报/待办拆解/表格/邮件草稿/每日复盘 | `skills/engine.js` |
| `guards.js` | 守卫 | 检查员、主动开口闸门、候选改写、质检重写 | `readModels/verifier.js`、`brakePolicy.js`、`recipeRewrite.js`、`quality/precheck.js` |
| `index.js` | 总入口 | 域清单、扁平注册表（promptId → 版本） | 后续评测/改动影响面查询 |

## 版本口径

- 每个域：`<DOMAIN>_DOMAIN_VERSION`（如 `PORTRAIT_DOMAIN_VERSION`）。
- 每个提示词：`PROMPT_VERSIONS['domain.prompt_id']`；`index.js` 的 `PROMPT_REGISTRY` 汇总。
- 纯文本/纯函数，**零依赖**：不 import 业务模块，动态词表/枚举/示例由调用方传入，保证五层架构 `shared-contract` 归层。

## 盘点：本轮已集中的提示词（38 个可观测出口）

| 域 | 提示词 | 原位置 |
| --- | --- | --- |
| persona | 后台任务执行者 system（research/其它） | `agentTasks/executor.js` |
| persona | 主动开口影子判断 messages | `readModels/proactiveShadow.js` |
| persona | 预览草案 system | `modelPreview.js` |
| persona | 质检重写兜底 system | `quality/precheck.js` |
| portrait | `L2_PROMPT` | `patternL2.js` |
| portrait | `PP_PROMPT` | `powerPressure.js` |
| portrait | `L3_PROMPT` | `riskL3.js` |
| portrait | `LAYOUT_PROMPT` | `judge/layoutSuggestions.js` |
| portrait | 分类标签 system（枚举 + 少样本示例） | `judge/classify/labelProducer.js` |
| maintenance | 过时判断 system / `outdatedPrompt` | `memory/outdated.js` |
| maintenance | 检索注 system / `glossPrompt` | `memory/gloss.js` |
| maintenance | 画像摘要 system / `summaryPrompt` | `memory/summary.js` |
| maintenance | 日记 system | `memory/diary.js` |
| maintenance | 每轮维护 system 外壳 + 5 个任务片段（关系/敏感度/复核/合并/归类）+ 4 个数据段 | `memory/maintenance.js`、`memory/steward.js`、`memory/mergeCandidates.js`、`memory/relationExtract.js`、`memory/topics.js` |
| maintenance | 记忆判定 system | `memory/judgeModel.js` |
| maintenance | 抽取时间/写法后缀（今天是…/相对时间/年龄写法） | `memoryExtract.js` |
| cards | 今日卡选题 system（含 pinned 开关） | `judge/cardTopics.js` |
| cards | 写卡 v1 system + 返修 user | `generate/tckCard.js` |
| cards | 版式库 v2（8 种版式） | `generate/tckCard.js` |
| cards | 写卡 v2/v3 版式细则 | `generate/tckCard.js` |
| files | 6 个技能 system + 公共规则 | `skills/engine.js` |
| guards | 检查员 system | `readModels/verifier.js` |
| guards | 主动开口闸门 prompt | `brakePolicy.js` |
| guards | 候选改写 prompt | `recipeRewrite.js` |
| guards | 质检重写抬头/事实段/产物段/尾部要求 | `quality/precheck.js` |

## 本轮未搬（明确登记，避免误判为“没有提示词”）

| 位置 | 内容 | 原因 |
| --- | --- | --- |
| `lib/prompts.js` | 主对话人设 `PERSONA`、动态上下文、记忆抽取、卡片、四我、四声、缺口、因果链 | **cc 保留文件**（COLLAB-GITHUB.md：AI 不碰）；本轮不改行为 |
| `server/tomorrow/chat/*`、`application/chat.js` | 说话风格【】段、意图路由/任务/记忆指导段 | 同上，cc 保留文件 |
| `server/tomorrow/memory/inject.js`、`memory/episodes.js`、`memory/recentChanges.js` | 记忆注入【】段与相对时间说明 | 与数据拼装耦合，搬动面大；登记为下一批（文案未改） |
| `server/tomorrow/application/chatFiles.js` | 附件内容围栏 `【附件「…」…】` | 是数据围栏而非指令，随附件数据拼接；未搬 |
| `server/tomorrow/generate/tckCard.js` | 正例 TSX（`EXAMPLE*`） | 可执行示例，作为代码资产留在生成层；下一批可再抽 |

## 验证（2026-12-11）

- 提示词快照：master `3eeb915` 与本次分支对 38 个出口逐字节比对，**0 差异**（构建器输入固定，逐字段 JSON 比对）。
- 全量 p5（Node 24.22.1）：`scripts/run-p5.cjs` **4240 用例，4239 pass + 1 skip / 0 fail**（约 191s）。
- `archtest`：`fiveLayers --target 40` 通过（原范围 20 / 完整 31）；`layerReview` 13/13；`dependencies` 通过。
- 说明：本机 PATH 的 Node 24.14 与 `node_modules` 的 Next CJS 命名导出不兼容（`NextRequest is not a constructor`，master 亦复现 226 条失败）；上述结果使用 `C:\Users\Administrator\reatoolchain\node-v24.22.1-win-x64\node.exe`。
