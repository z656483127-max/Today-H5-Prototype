# A3 活材料 · 证据与交付（R7 P1-A）

分支：`dsh/ta-a3-materials`（worktree `D:\r3tmp\wt-ta-a3-materials`，基线 `origin/master 85eb54c7`）。

## 1. 探针结果（可复跑）

```
node docs/evidence/today-align-r7-20261214/a3/probe.mjs
```
→ `probe-result.json`：
- `workArtifactSpec` 10 条 audit 探针 **hijackCount = 0**；显式模板/脚手架 6 条全部命中（proposal/weekly/project-status/timeline）。
- 默认模型材料判定 10 条全部 `material=true`（含 `给带豆包去洗澡写份周报`、`给带豆包去洗澡做一份给家人看的照护安排`、`把下周三评审做成可视化报告页`、`帮我写一份周报模板`、`给这件事列个待办计划`）。
- V2 before 探针：`给这件事列个待办计划` → composer chat / routeIntent chat / `deterministicTaskEligible=false` / material；`帮我写一份周报模板` → spec null / document / material。
- `tidy`：干净输入逐字不变（`cleanIdentity=true`）；脏输入 before `duplicateLines=1, emptySections=2, gapLines=4` → after `0 / 0 / 3`。

## 2. 定向测试（`targeted-tests.log`；46 tests / 46 pass）

```
node --test server/tomorrow/active-materials.test.mjs server/tomorrow/work-generation.test.mjs \
  server/tomorrow/chat-doc-artifact-register.test.mjs server/tomorrow/work-receipts.test.mjs server/tomorrow/intentRouter.test.mjs
```
- `server/tomorrow/active-materials.test.mjs`（新增，9 tests）：探针/显式模板；V2 探针+人话失败文案；`tidyMaterialMarkdown`/`materialQualityReport`；面板源码契约；
  **真实 `/api/chat` + 脚本化模型**：`给带豆包去洗澡写份周报` → 模型收到活材料规则 + 真实来源 brief（任务/相关记忆，脱敏手机号，不含「周五交方案/周远/美式/他人记忆」）；`generate_document` 产物登记 `template=null/origin=chat.document/taskId/projectId`、`sourcesCount===sources.length`、`sourceRefs⊆sources`、A1 audit 口径 0 违规；下载 docx 可打开、重复行 1 次、待补充≤3、空节删除、无无关源；SSE/下载卡/R3 不回归；
  第二轮带 docId 更新 → 实体版本≥2、新 hash 可下载、R3 同 docId 不双写保持；
  模板面板 POST `/api/tomorrow/artifacts`：无 requestKey auto key → 同来源 duplicate；任务标完成+新记忆 → 同标题同 docId 新版本（同天可多份）；weekly/project-status 产物 audit 口径 0 违规；
  显式模板 rule 分支仍可用（不调模型、artifact.created、audit 口径 0 违规）。
- 已跑过且全绿的受控回归（122 tests / 122 pass，见交付报告）：`work-generation`、`work-receipts`、`work-security`、`work-memory`、`work-memory-links`、`chat-doc-artifact-register`、`judgment-capture`、`work-routing`、`chat-artifacts-route`、`chat-task-rule`、`intentRouter`、`artifact-gate-unified`、`active-materials`。
- 全量 p5 由 lead 合并后统一跑（本 worktree 未跑全量；manifest 因旧测试按新契约更新需 lead 刷新）。

## 3. 关键行为 / 改动文件

- `server/tomorrow/intentRouter.js`：`workArtifactSpec` 仅显式模板/脚手架命中；新增 `explicitTemplateSpec` / `materialIntentOf`；`composerRoute`/`routeIntent` 判定未改。
- `server/tomorrow/chat/reply.js`：规则 artifact 分支仅 `explicitSpec`；默认材料 → 模型 + 活材料规则 + 来源 brief + 产物工具（noTools 也开）+ `docReminder` 覆盖材料轮；`TASK_RULE_MARKER` 负向前瞻修 `给这件事列个待办计划` 被抢建任务。
- `server/tomorrow/generate/workPipeline.js`：`buildMaterialBrief`（真实 owner 来源/≤上限/脱敏/版本清单）；`tidyMaterialMarkdown`；`materialQualityReport`；`buildWorkModel` 数据自适应（同源不跨节、无未声明空节、缺口≤3、无卡点不硬列）；来源仅标题+任务标题 bigram；`dueAt` null 不再变 0；`sourcesCount===sources.length`；auto requestKey 升级为来源内容指纹；`artifactTitleOf` 去模板短语。
- `server/tomorrow/application/workActions.js`：`artifactTitleOf` 去模板短语；`artifact.no_source` 人话文案（不暴露 projectId/taskId/sources）。
- `app/api/chat/route.js`：`toolContext.materialContext` 注入 brief；`generateDocument`/`generateVisual` 对材料请求做 `tidyMaterialMarkdown`（干净输入逐字不变）；登记内容指纹用后处理后的 markdown。
- `public/js/tomorrow-tasks.js`（材料片段）：主按钮「生成合适材料」+ 推荐形态 + 「更多形态（可选模板脚手架）」+ 移除按天 requestKey + 版本/duplicate 文案 + 模板 null 显示「AI 现写」。
- 旧测试按新契约更新：`work-generation.test.mjs`、`work-receipts.test.mjs`、`work-routing.test.mjs`、`judgment-capture.test.mjs`、`chat-doc-artifact-register.test.mjs`、`intentRouter.test.mjs`、`chat-task-rule.test.mjs`、`chat-artifacts-route.test.mjs`（原因见 `docs/plan/活材料生成-设计说明.md` §6；均保留等价强度，未削断言）。
- 文档：`docs/plan/活材料生成-设计说明.md`。

## 4. 需 lead 登记

1. **layer-review 重锚**：`server/tomorrow/generate/workPipeline.js` evidenceLine `454 → 532`（evidence 文本不变：`export async function generateWorkArtifact({ actor, request, env = process.env, nowMs = Date.now() } = {}) {`；层 4 不变）。其余已查锚点未动：`chat/reply.js` 140、`intentRouter.js` 22、`workActions.js` 82。
2. **新测试文件入 p5**：`server/tomorrow/active-materials.test.mjs`（9 cases）→ `package.json` p5TestFiles / `scripts/p5-manifest.json` 刷新（cases/files 增加 9；旧测试内容变化导致 manifest 校验不一致，需显式刷新）。
3. **无新增运行时文件**；无 env 新开关；无新路由/数据模型变更。
4. 旧测试内容变更清单（manifest 刷新原因）：见 §3 与设计说明 §6。

## 5. 未做 / 限制（如实）

- 模型路径“数字可溯源”仅提示词约束 + `materialQualityReport` 统计（不阻断/不重写正文）。
- 聊天同 docId 更新只前进文档实体版本（R3 契约：work-artifacts 不双写、不覆盖原行）；任务面板模板路径来源变化则新增登记新版本（同 docId）。
- 可视化自由版式引擎未新增（沿用 `generate_visual_page` 模型 markdown 渲染）；固定模板仅做数据自适应。
- 未改 `chatArtifactRegistry.js`/`lib/tools.js`/`lib/prompts.js`（不在 A3 写范围）；模型路径登记来源仍由 R3 helper 选择（与 brief 同源规则）。
- 未做真机 390 截图（V1/V2 复验）；全量 p5/tsc/build 由 lead 合并后统一跑。
