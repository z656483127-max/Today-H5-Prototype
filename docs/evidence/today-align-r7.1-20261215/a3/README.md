# R7.1 A3（B3）证据 · 2026-12-15

分支 `dsh/ta-a3-r71`（从 `afdb7434` 开）；工作树 `D:\r3tmp\wt-ta-a3-materials`。只做 B3 三项（D5 客户版 / 星期时区 / D6 weekly 新版本登记），保留 R7 活材料默认模型路径。

## 1. 探针（可复跑）

```
node docs/evidence/today-align-r7.1-20261215/a3/probe.mjs   → probe-result.json
```
关键结果：
- D5：客户版 fixture **30 处「待补」** → 处理后 **0**；质量报表 gapLines 20 → **3**；唯一 `## 需要你确认` 3 条；主文无表格残留；`gapCount === gaps.length === 正文需确认条数 === 3`；干净输入逐字恒等。
- 星期：`2026-12-15` = **周二**；`correctShanghaiWeekdays` 4 例全对；PST 子进程（`TZ=America/Los_Angeles`，本地日 12-14）→ `fixed=12月15日（周二）`、`humanWhen=12月15日（周二） 9:00`、`modelNowText=2026-12-15 00:30 周二（Asia/Shanghai, UTC+08:00）`。
- 文案 cue：`把客户提案改成给客户看的版本` → chat + material + update=true（进入默认材料 brief+tidy 路径）；`给带豆包去洗澡写本周周报` → document + material；`帮我写一份周报模板` → document + material（非固定模板）。

## 2. 定向测试（`targeted-tests.log`；**125 tests / 125 pass**）

文件：`active-materials`、`work-generation`、`work-receipts`、`work-security`、`work-memory`、`work-memory-links`、`chat-doc-artifact-register`、`judgment-capture`、`work-routing`、`chat-artifacts-route`、`chat-task-rule`、`intentRouter`、`artifact-gate-unified`。

`server/tomorrow/active-materials.test.mjs` 新增 R7.1 用例：
- ⑩ **D5 纯函数**：客户版提案（30 处待补，含 `此段待补`/`**待补**`/表格逐格待补/6 行案例表/6 行交付表）→ 无「待补」、无空表、唯一 `## 需要你确认`、≤3 条、gaps 一致、无空节/无复读；全占位文档 → 精简诚实短稿（含“当前来源里还没有可直接引用的具体内容”+≤3 确认项）；干净输入恒等。
- ⑪ **星期时区**：`2026-12-15`→周二（标题/正文/ISO/年月日写法）；PST 子进程仍周二且本地日 12-14；模板 timeline（visual）与 weekly（docx）以错误「12月15日 周一」标题请求 → 产物 title/filename/正文校正为周二、生成时间显示 `2026-12-15 00:30（Asia/Shanghai）` 而非 UTC 12-14。
- ⑫ **D5+D6 端到端（真实 /api/chat + 脚本化模型）**：`把客户提案改成给客户看的版本` → 活材料规则注入；模型返回 30 处待补 + 标题「12月15日（周一）」+ 回复「还空着五处待补」→ 下载 docx：0 处待补、1 个 `需要你确认`、3 条需你确认、无空表；回复追加 `（更正：缺的信息共 3 处…）` 与 `（更正：12月15日是周二…）`；artifact `title/filename` 周二、`gaps.length===3` 且 `sectionId='body'`、audit 口径 0 违规；新客户版进入 `/api/tomorrow/artifacts` 列表。
- ⑦ 更新（D6）：同主题第二轮 docId 新版本 → 实体版本≥2、新 hash 可下载、**新版本新增 1 行登记**、旧行保留旧 hash 仍可下载、任务材料列表最新一项=新版本；⑧ 计数同步。
- `chat-doc-artifact-register.test.mjs` ③⑥ 按 D6 修订：helper 同 docId 新版本→登记新行（requestKey `chat-doc:doc:<id>:v2`）、同 docId+version 重放→duplicate requestKey；同 docId 聊天新版本进 `/api/tomorrow/artifacts?taskId`、`taskWork.artifacts`、`trace.artifacts` 最新项并保留旧版本/版本历史/旧 hash 下载（requestKey 断言 `:v1`）。

## 3. 文件与契约

- 改动文件/契约详见 `docs/plan/R7.1-活材料-修订说明.md`。
- 需 lead 登记：测试内容变更（`active-materials.test.mjs` 9→12 cases；`chat-doc-artifact-register.test.mjs` ③⑥ 期望按 D6 修订）→ 刷新 p5 manifest/总数；**无新增运行时文件**；`layer-review` 锚点未移位（workPipeline 532 / chatArtifactRegistry 65 / chat/reply 140 / intentRouter 22 / workActions 82 均已核对与 afdb7434 一致）。
- 未做/限制：tidy 为确定性文本规则（主题取小标题/表头/首列）；模型正文非保留数字仍只提示词约束（R7 既有限制）；回复更正为追加式；未做真机 390 截图（V1/V2）；全量 p5/tsc/build 由 lead 合并后跑。
