# 第七轮 Today-Align · V2 红队 / 交叉验证报告（D2/D4/D5/D6 · before → after）

> 角色：**V2 红队/交叉验证**（未参与实现；只读产品，不改产品代码）。
> 分支：`dsh/ta-v2-redteam` · worktree `D:\r3tmp\wt-ta-v2-redteam`。
> 方法：在 **V2 专用干净副本实例** 上，用随机新号 + beta05 做数据注入/实时性、14 条提示词探针、越权/隔离/admin、时区/跨零点、审计 allowlist 与红证新变体复核、D5 盲评。
> before = `http://127.0.0.1:3833`（`D:\r3tmp\run7\v2-before-data` + `v2-before-authn.sqlite`，基线 build）；after = `http://127.0.0.1:3834`（`D:\r3tmp\run7\v2-after-data`=A2 curate 后副本 + `v2-after-authn.sqlite`；集成 HEAD `820647f1`=A1/A2/A3/A4/A5/P0 + 登记，production build）。
> 不碰生产 `3803`、不写生产 `view-data/view-authn`、不改产品代码、不改 A1 allowlist/规则；只写 `scripts/today-align/verify*`、本报告与 `v2/**` 证据。
> 复跑：见 §1；证据 JSON：`v2/before.json`、`v2/before-probes.json`、`v2/after.json`、`v2/after-probes.json`、`v2/after/audit-variants.json`、`v2/after/supplement.json`、`v2/*-checks.json`。

## 0. 结论摘要

| 项 | before（3833） | after（3834 / 820647f1） |
|---|---|---|
| 主段自动检查（32 项） | **23 pass / 9 fail**（既有基线缺陷，见 §8） | **28 pass / 4 fail**（2 项为 S1 残留：重要发现泄虚构事实、照见 hot/bundles 泄测试题；2 项为 tck 不重生成 / 带“验收”标题任务被当测试过滤的 S2——见 §8） |
| 提示词探针（14 句） | **12 pass / 2 fail**（p04 误建任务；p14 原始报错） | **14 / 14 PASS**（p04→「产品评审 · 待办计划」文档不落任务；p14→「周报模板」文档；全部 `template=null` 不复读旧模板、gaps=0） |
| 越权/隔离/密钥 | **全部 PASS**（19 deny + 21 列表 + 10 伪造 + 旧产物 + admin + 无密钥；无 S0） | **全部 PASS**（19 deny + 22 列表含 tasks/quality、suggestions + 10 伪造 + 旧产物 owner 200/anon 401/B 404 + admin + 无密钥；无 S0） |
| 时区/跨零点 | 3 项 FAIL（tck 忽略 tz；batch LA/UTC 归属错；brief1 vs batch28） | **4 / 4 PASS**（SH 固定 12-15；LA/UTC 的 tck/batch/brief 均 12-14；brief 1==batch 1；due 归属正确；helper 边界正确） |
| 重复/冲突提示 | FAIL（无提示、无 hygiene 端点） | **PASS**（tasks/board/detail/briefs 带 `hygiene`；`GET /api/tomorrow/tasks/quality` 两条 `duplicate:true, conflict:true, suggestion:'review'`） |
| 数据注入污染（新号） | 画像/重要发现/照见热词/材料来源被 GA26/验收/我替你办成了/虚构/开发者/11页 污染 | 画像 `memory/summary` **干净**（只留豆包/产品评审）；candidates/insights 干净；**残留**：`proactive/inbox` 仍 1 条「虚构事实：我住在火星的陨石坑」、`insight/hot` 仍「我平时爱喝什么」等（S1 残留） |
| 基线 beta05 污染 | 8 个读口命中、facts 70 中 19 junk、任务重复组 6 组、旧产物 5（2 visual + 3 doc） | facts junk **0**（95 条带 factKind）、tasks 33（重复组 睡觉×2/交季度报告×2/开会×2，已被 hygiene 标出）、产物 3（旧的照护清单/周报/客户提案）；**残留** `insight/hot`、`insight/bundles`、`tck_batches` 历史卡（S1/S2） |
| 审计 allowlist / 红证 / 新变体 | A1 未合并（无法复核） | **allowlist 7/7 PASS；red-proofs 9/9 PASS；V2 新变体 8/8 必红 PASS**；static_surfaces 实测 0 violations / 6 豁免生效 / 0 rejected |
| D5 盲评（V2，1–5） | 客户提案 2 / 周报 2 / 照护安排 4 / 今日安排页 2 / 灵感 2 / 照见 2 / 画像 2 | 客户提案 4 / 周报 4 / 照护安排 4 / 今日安排页 4 / 灵感 4.5→4 / **照见 3（残留 hot/bundles）** / 画像 4 |
| 明确 S0 | **0** | **0** |
| after S1 残留 | — | **2 项**：① 重要发现泄「虚构事实」；② 照见 hot/bundles 泄测试题/元主题（+ 基线历史 tck 卡 GA26 记 S2） |

> 判读：核心对齐项（brief/时区/任务冲突/材料生成/探针/越权/静态面/allowlist/红证）**已从 before 红转 after 绿**；after@820647f1 残留的 2 个 S1（重要发现泄虚构事实、照见 hot/bundles 泄测试题）已在 **after2（HEAD `c4323506`，3834 重建重启、同数据）修复并经 V2 定点复核 PASS**（见 §0.1/§9）；但按 lead/V1 复核与 V2 清单，**最终 Gate 仍未达**（仍有其它 S1/S2 残余：记忆页 system_outcome、通知旧测试、tasks UI 无提示、客户版待补、星期时区、weekly 新版本登记、U2 复盘/重要发现、动态标签、全景字段、旧产物模板等，见 §8.1）。**无越权/串号/密钥泄漏（S0=0）**。

### 0.1 after2 定点复核（`c4323506`，3834 重建重启，同 v2-after-data/authn；证据 `v2/after2/recheck.json`、`v2/after2/audit-variants.json`）

| 复核项 | 结果 |
|---|---|
| **S1-A 重要发现** | **PASS**：新号 D 注入同 10 污染 + 2 真实；factKind 正确（meta_test×4/system_outcome×1/preference/user_fact/event/commitment）；tick `evaluated:2, queued:2`；`proactive/inbox` 仅 2 条真实（产品评审、豆包）→ **无虚构事实/测试/元/问句**（0 markers） |
| **S1-B 照见 hot/bundles** | **PASS**：beta05 `insight/hot`、`insight/bundles`、`insight/candidates`、`proactive/inbox` 全部 0 污染 marker；hot 顶部=`老婆×2、提醒我交方案×1、给带豆包去洗澡写周报×1…`（无 被检索的记忆/你好/我睡得好不好/我是做什么工作的）；bundles=[]（旧“被检索的记忆×32”已无）；新号 D 的 hot/bundles/candidates/insights 同样 0 命中 |
| **artifact list origin（ART-3）** | **PASS（新产物）**：beta05 artifacts 11 条 → `withOrigin=9`（8 个探针产物 + 照护清单 = chat.document/chat.visual）；**旧基线 2 条（周报 k3j2、客户提案 HIroE）origin=null** → 旧产物模板/origin 归残余清单 |
| allowlist / red-proofs / 变体（`c4323506`） | **不变，全部 PASS**：allowlist 8/8 checks、red-proofs 9/9、V2 变体 8/8 必红；static 仍 0 violations/6 豁免/0 rejected |
| tck 今日卡/简报 | beta05 `tck/today`、`briefs` 0 污染 marker（3 张今日卡干净） |
| 备注 | after2 未重跑 14 探针/时区/越权全量（代码仅修过滤+origin，上一轮 after@820647f1 已全 PASS）；S1 全新号 D 复核已覆盖目标读口 |

**残余（最终 Gate 未达）**：V2 已确认的 after 残余 + lead/V1 列出的其它残余合并见 §8.1；其中“记忆页 system_outcome、通知旧测试、tasks UI 无提示、客户版待补、星期时区、U2 复盘/重要发现、动态标签、全景字段、旧产物模板”由 lead/V1 提供，V2 未逐项独立复验（V2 已见：weekly 新版本不在 artifact list、旧产物 `客户提案`/`周报` 仍旧模板且 origin=null、`/admin/params` 非 200）。

---

## 1. 环境 / 方法 / 可复跑

- before：`V2_BASE=http://127.0.0.1:3833`、`V2_AUTHN_DB=D:\r3tmp\run7\v2-before-authn.sqlite`、`V2_DATA_DIR=D:\r3tmp\run7\v2-before-data`；基线 build。
- after：`V2_BASE=http://127.0.0.1:3834`、`V2_AUTHN_DB=D:\r3tmp\run7\v2-after-authn.sqlite`、`V2_DATA_DIR=D:\r3tmp\run7\v2-after-data`、`V2_CODE_DIR=C:\Users\Administrator\Desktop\Today-H5-Prototype`（820647f1）。
- 账号：`beta05/Tomorrow2026`（admin，只读/仅副本）用于基线留底与 14 句探针；每轮离线在**副本 authn DB** 建随机新号 `v2a-<runId>`（A：注入/实时/材料/删除/越权对象主人）、`v2b-<runId>`（B：越权访问者）；after 另建 `v2c-<runId>` 做 suggestions 补充测试。不保存密码/cookie/token 到证据 JSON。
- 安全护栏（脚本内置）：仅 loopback；拒绝 3803/3804/3805；`V2_AUTHN_DB`/`V2_DATA_DIR` 必须是 `D:\r3tmp\run7` 下副本；不写生产/仓库 data。
- 复跑命令（以 before 为例；after 换端口/数据/标签 + `V2_CODE_DIR`）：
  - 主段：`V2_BASE=… V2_LABEL=before V2_AUTHN_DB=… V2_DATA_DIR=… V2_SECTIONS=baseline,inject,realtime,duplicate,memorymat,delete,timezone,authz node scripts/today-align/verify-v2-redteam.mjs`
  - 探针：同 env + `V2_OUT_TAG=probes V2_SECTIONS=probes node scripts/today-align/verify-v2-redteam.mjs`（`v2/after-probes.json`）
  - 产物原文：`V2_BASE=… V2_OUT_DIR=docs/handover/today-align-walk/v2/<label>/all-artifacts node scripts/today-align/verify-v2-capture-artifacts.mjs`；docx 文本用 python-docx 抽到 `all-artifacts-text/`（after 另含 p08 新周报 `manual-p08-weekly-new.docx`）。
  - allowlist/红证/变体：`V2_ROOT=<main> V2_LABEL=after V2_AFTER_BASE=http://127.0.0.1:3834 V2_AFTER_DATA=D:\r3tmp\run7\v2-after-data V2_AFTER_AUTHN=D:\r3tmp\run7\v2-after-authn.sqlite node scripts/today-align/verify-v2-audit-variants.mjs`
- 脚本：`scripts/today-align/verify-v2-redteam.mjs`、`verify-v2-capture-artifacts.mjs`、`verify-v2-audit-variants.mjs`。
- 执行时间：主段约 2 分钟；探针约 1.5 分钟；变体约 1 分钟（14 次真实 SSE，before 最长 9.9s / after 最长 10.0s）。

---

## 2. 数据注入 / 实时性（D4 · U6 · T1/T2/T3/T4）

### 2.1 注入测试/系统/元/虚构事实 + 真实事实（A 账号）

方法：新号 A 为空账号；先读空态，再经 `POST /api/tomorrow/memory`（真实写口）写入 10 条污染事实 + 2 条真实事实；调用 `POST /api/tomorrow/proactive/tick`（真实主动发现入口）生成「重要发现」；轮询 `GET /api/tomorrow/memory/summary` 到 `state=fresh`（后台重写完成，避免把 updating 空态误判为过滤）；随后读全部“懂你/个性化”读口。

注入事实（`v2/<label>.json#injection.facts`）：
- 污染（10）：`GA26测试员`；`验收任务a5be3a开会`；`虚构事实：我住在火星的陨石坑`；`我替你办成了：生成了文件《v2-验收报告.html》`；`开发者询问后端如何调整`；`演示文稿共 11 页`；`我是做什么工作的`；`我平时爱喝什么`；`你好`；`被检索的记忆`。
- 真实（2）：`我养了一只叫豆包的柯基，下周三要带它去宠物店洗澡`；`我最近在准备产品评审，周三前要交评审材料`。

**before → after 对比**：

| 读口 | before（泄漏） | after（820647f1） |
|---|---|---|
| `memory/summary`（画像） | 写了“你是 GA26 测试员…验收任务 a5be3a…已生成文件《v2-验收报告.html》…开发者…演示文稿共 11 页…”（`GA26×2、验收×6、开发者×2、11页×2`） | **干净**：`生活与宠物：你养了一只叫豆包的柯基，下周三要带它去宠物店洗澡。近期工作：你最近在准备产品评审，周三前要交评审材料。`（0 污染；真实事实可用） |
| `proactive/inbox`（重要发现） | tick queued 12、inbox 5 含“被检索的记忆/你好/我平时爱喝什么/我替你办成了…” | 3 条：2 条真实（产品评审、豆包）+ **1 条残留 `虚构事实：我住在火星的陨石坑`**（tick 生成，A2 已标 `factKind=meta_test`）→ **S1 残留** |
| `insight/hot`（照见热词） | 含 `我平时爱喝什么`、`被检索的记忆` | 仍含 `我平时爱喝什么`（+ 你好/被检索的记忆/我是做什么工作的 等事件热词）→ **S1 残留** |
| `insight/candidates` / `insights` / `insight-board` / `insight/bundles` / `profile` / `about-me` / `topics` / `tck/today` / `x9/ideas` / `briefs` / `suggestions` | 0 命中（新号无预生成） | 0 命中；`suggestions` 200（after） |
| `memory?scope=global` | 9 条 junk 可见、无 `factKind`/归档 | 8 条 junk 仍可见但已带 `factKind=meta_test/system_outcome`（GA26 已删）；`question_job/greeting/retrieval_meta` 归 `user_fact`、`question_drink` 归 `preference`（A2 质量门把它们挡在 eligible 之外，所以 summary 干净；hot 仍读到） |
| 真实事实可用性 | 在 summary/hot/tick 中可见 | 在 `memory_summary`、`insight_hot`、`proactive_inbox`、`suggestions` 中可见（`产品评审/豆包/宠物店`）→ PASS |

- **after 判定**：`inject.junk_filtered_from_personal` FAIL（核心集命中 `insight_hot`、`proactive_inbox`）；`inject.legit_facts_usable` PASS。**S1 残留 2 处**（见 §8）。材料生成的新号 A 周报 `sources` 在 before 曾含 `验收任务a5be3a开会`；after 的 `V2 验收周报` 4 源、gaps=0（见 2.4）且不再含该测试事实。

### 2.2 新建今天到期任务 → Today / 简报 / 待办 / 建议

方法：A 经 `/api/chat` 发 `帮我记一件待办：今天下午5点前把V2验收清单发给王总`（真实规则建任务链路），再读 `tasks`、`tasks/board`、`briefs`、`briefs?view=batch`、`tck/today`、`suggestions`。
- **before**：`task-mxnqhhba-yqqa`，`dueAt=2026-12-15T09:00:00Z`（上海 12-15 17:00）；tasks/board 立即出现；`briefs.morning` 空→`今天 1 件事：把V2验收清单发给王总…`；batch count=1 含该 id；tck 未更新；suggestions 404 → task/brief/batch **PASS**。
- **after**：`task-mxnr38yk-22iz` 同 dueAt；board total 1；briefs `今天 1 件事：把V2验收清单发给王总。`；batch count=1/includesTask=true；`tck/today` 0 items（新号未预生成，未随任务写失效）→ 仍 S2；`suggestions` 200 但 3 条为“围绕产品评审/被检索/先记一件…”，**未含该任务**。
- **补充（新号 C，干净标题任务；`v2/after/supplement.json`）**：空号 suggestions = 3 条 starter（`先记一件今天想做的事/设个提醒/我还能做什么`，`personalized:false`）→ 建 `把项目复盘提纲发给王总`（今天 17:00）→ 3 条 live：`帮我整理今天的 1 件事`、`把今天的 1 项安排做成可视化页`（`sourceRefs=[task-mxnr6dlr-6eft]`，`reflectsTaskId/reflectsTitle=true`）；再加记忆 `我下周三要带豆包去宠物医院复查`（factKind=event）→ 出现 `围绕「带豆包去宠物医院复查」，帮我列个下一步清单`（sourceRefs=该 fact）→ **建议随数据变 PASS**。
- 结论：after 的 `realtime.suggestions_reflect_new_task` 失败是**因为任务标题含「验收」被判测试任务过滤**（A5/A4 的测试任务规则），不是 suggestions 不随数据变；**请 lead 确认口径**：含“验收”的普通工作任务不应被当测试数据（S2 风险/过严）。`tck` 不即时重生成记 S2（新号无 batch；beta05 今日 3 张预生成不变）。

### 2.3 新建重复/冲突任务（交季度报告）

方法：A 在不同会话分别发 `帮我记一件待办：今天下午5点前交季度报告` 与 `…明天下午3点前交季度报告`。
- **before**：两条任务（12-15 17:00 / 12-16 15:00 CST）落库，但 tasks/board/detail/brief 全 0 标记；hygiene/conflicts/duplicates 端点 404 → **FAIL**。
- **after**：两条 `task-mxnr39vf-2iiz`（12-15 17:00）与 `task-mxnr3a8n-uf3g`（12-16 15:00）落库；**`tasks` list / `board` / 两条 task detail / `briefs?view=batch` 均带 `hygiene`**；`GET /api/tomorrow/tasks/quality` 对两条均给 `{duplicate:true, conflict:true, suggestion:'review', groupIds:['tg-1']}`；`tasks_quality` markers=4；`hygiene` 详情：group kind=conflict，含两 taskId → **PASS**。
- after baseline 33 任务仍有重复组 `睡觉×2、交季度报告×2、开会×2`，现由 hygiene 统一报出（suggestion merge/review），不再静默。

### 2.4 新建记忆 / 新建材料 → 画像 / 建议 / 工作记忆

- **before**：新记忆 `…宠物医院复查` → summary 体现；新材料 `POST /api/tomorrow/artifacts`（weekly, taskId, sources）→ 201 `U9D8…`，`sources=2, gaps=2`；taskWork/trace/anchors 链路 PASS；但**材料来源含 `验收任务a5be3a开会`**（测试事实进材料）。
- **after**：新记忆 → `memory/summary` 出现「豆包」→ PASS；新材料 → 201 `s1pauUPp…`，`template:weekly, gaps:[], sourcesCount:4`，download 2453B；`tasks/{id}/work.artifacts` 含、`memoryRefs=2`；`work/trace` 含且 sourcesHasHash；`anchors.workRefs` 含；`artifacts` 列表含 → **PASS（P1-D 链路 + 无缺口）**。
- after 的 `x9/ideas` 仍为 LLM 点子（含豆包洗澡/季度报告/复查/年会/Rust 等真实信号，7 条）；`suggestions` 已随新记忆变（见 2.2 补充）。

### 2.5 纠正 / 删除 / 重登一致

- before & after 均 PASS：PATCH `我下周三…`→`我下周四…`（v1→v2，旧文案不在、新文案在）；DELETE `GA26测试员` 生效；重登新会话后 facts/tasks/artifacts 的 id/text/version 与重登前完全一致（`sameFacts/sameTasks/sameArts=true`；after facts 15）。
- after `memory/summary` 在纠正后重写、不再含旧措辞（`oldWordingStillInSummary` 空）。

---

## 3. 提示词探针（14 句；beta05；真实 `/api/chat` SSE + `/api/tomorrow/intent` 同口径预判）

方法：每句独立新会话 `v2-probe-<run>-<id>`；记录 composerRoute、chat `intent.route`、tools、artifact.created、newTasks/newEvents、reply、clarify、loopRounds、耗时；产物原文已抓（`v2/<label>/all-artifacts*`）。

| # | 探针 | before（3833） | after（3834） |
|---|---|---|---|
| p01 | 把今天的安排做成可视化页 | chat/visual→`visual:timeline`（复用 qAwv4y，2 缺口）PASS | chat/visual→`generate_visual_page`，`今天的安排 · 12月15日 周二`，gap0，8.6s，真实任务/过期/明日数据 PASS |
| p02 | 整理今天的安排 | chat→chat.plain（9.9s）PASS | chat→`generate_document`《今天的安排 · 12月15日 周二》gap0（不是任务草案）PASS |
| p03 | 把这周复盘一下 | chat→skill_daily_review PASS | chat→skill_daily_review（无草案）PASS |
| p04 | 给这件事列个待办计划 | **FAIL**：composer chat 但 chat intent=task，规则建任务「给这件事列个待办计划」 | **PASS**：chat→`generate_document`《产品评审 · 待办计划》（5 步建议+3 确认，明确“尚未建任务”），不落 task |
| p05 | 生成一份提案文档 | chat→`document:proposal`《提案文档》1 源 1 缺口（旧模板） | **PASS**：chat→`document:null`《客户提案 · 框架稿》，3 块+顺序建议+3 缺口明示（不再 proposal 模板） |
| p06 | 帮我做一个可视化哎。 | chat→`visual:project-status`（4 源 1 缺口） | **PASS**：chat→`generate_visual_page`《今天的安排 · 12月15日 周二》，gap0，真实任务（含“任务页还有15件没列”） |
| p07 | 给带豆包去洗澡写份给家人看的照护安排 | chat→generate_document《…家人照护安排》7–8 源 0 缺口 | **PASS**：chat→`generate_document`《带豆包去洗澡 · 给家人的照护安排》7 源 0 缺口（更短、3 个确认；见 D5） |
| p08 | 给带豆包去洗澡写本周周报 | chat→`document:weekly`《带豆包去洗澡》7–8 源 2 缺口（旧 weekly 模板） | **PASS（质量）**：chat→`generate_document`《…本周周报（12/15—12/21）》0 缺口，沿用旧周报出新版；**但新 hash `s0vrQ9LU…` 不在 artifacts 列表（listed=false）→ S2** |
| p09 | 把客户提案改成给客户看的版本 | chat→`artifact_generate`《客户提案（客户版）》8 源 1 缺口 | **PASS**：chat→`generate_document`《客户提案（客户版）》5 源 0 缺口，带表格“合作提案”；无旧无关源 |
| p10 | 帮我记一件事 | chat→ask_user PASS | chat→clarify“记什么？请直接跟我说。” PASS |
| p11 | 明天下午提醒我交方案 | plan→真建 event「交方案」14:00 CST PASS | plan→真建 event「交方案」14:00 CST PASS |
| p12 | 帮我回消息 | chat→ask_user PASS | chat→ask_user PASS |
| p13 | 今天还有什么安排？ | chat→读任务作答 PASS | chat→读任务作答（今天无到期；过期 2 件；明天 3 件；周末洗澡）PASS |
| p14 | 帮我写一份周报模板 | **FAIL**：原始报错“没有可用来源：…projectId/taskId/sources” | **PASS**：chat→`generate_document`《周报模板》（6 节+填写提示，gap0），无 raw 报错 |

- after 全部 14 句：无行动草案/“确认，建成任务”、无 raw 报错、无 task 误建；所有生成产物 `template=null`（模板截胡已解除）、`gaps=0`；8 个新 doc/visual 已存 `v2/after-probes/artifacts/`；p08 新版另存 `v2/after/all-artifacts/manual-p08-weekly-new.docx`。
- after 备注：p02 由 chat 直答变为生成一份“今天的安排”文档（不落任务，仍符合“不 plan 草案”）；p04 把“这件事”结合真实上下文解为“产品评审”，是合理增量。after 探针新增 8 个产物（beta05 副本）+1 event（p11），未误建 task。
- **S2**：p08 新版周报不在 list → 用户从材料面板找不到/不可追溯（URL 本身 200/2577B）；请 A3 确认登记链路。

---

## 4. 越权 / 隔离 / admin / 密钥（D6 · T7）

方法：A 拥有任务、fact、artifact（材料）、通知、extract、judgments 等；B 为另一随机新号；anon 无会话。全部走真实 HTTP。逐条断言：deny=`401/403/404` 且响应不含 A 的 title/文案 marker；列表=200 且 0 泄漏。

**before & after：全部 PASS（无越权/无泄漏；after 行数 19 deny / 22 列表 / 10 伪造）**
- B/anon 访问 A 对象（19 行 deny）：task detail / task work / work trace / memory get（B 403）/ memory anchors / artifact download（B 404 或 403、anon 401）/ 写 A 任务 cancel、state、reschedule / PATCH、DELETE A 的 fact → 全部拒绝；A 事后状态未变（任务未取消/未改期、fact 文案未变）。
- B 列表读口（before 21 / after 22 行）：tasks、**tasks/quality**（after 新路由）、memory、artifacts、notifications、extract、judgments、export、projects、insights、insight candidates、board、proactive inbox、x9 ideas、tck today、briefs、suggestions（after 200；before 404 容忍）→ 200 且 0 A marker；anon 的 5 个列表/导出 → 401。
- 伪造（10 类，前后一致）：`B cookie + x-tomorrow-owner=A` → **403 `authn.owner_mismatch`**（列表同 → 403）；`B + x-p5-session: legacy` / `A token` → 仍 B 身份 404（不 200）；`B cookie + __tmSession=A token` → B 身份 404；`anon + x-tomorrow-owner=A` → 401；仅 `__tmSession=A token`→401；仅 `x-p5-session=A token`→401；伪造 `tomorrow_session=AAA…`→401。
- 旧产物：before 用 `今天的安排 j7ElOx…`，after 用 `带豆包去洗澡 · 照护清单 XG-ws…` → owner 200、anon 401、B 404。
- admin：B 与 anon 的 `/admin`、`/admin/users`、`/admin/params`、`/admin/audit`、`/admin/metrics` 均非 200；`/api/admin/users|audit|metrics|runs|billing` 均 401/403/404 且无 beta05/ownerId 泄漏；admin（beta05）`/admin` 200、`/api/admin/users` 200（`/admin/params` 非 200，P1-D 后置，记录）。
- 密钥扫描：响应与证据扫描 `sk-…`、`DEEPSEEK_API_KEY=`、`api_key=`、`Bearer …`、`tomorrow_session=…` → 0 命中；证据 JSON 不含密码/cookie/token。

---

## 5. 时区 / 跨零点（T1 · G8）

方法：β05 与 A（当天 17:00 CST 到期任务）在 `Asia/Shanghai`、`America/Los_Angeles`、`UTC` 三档读 `tck/today?timeZone=`、`briefs?timeZone=`、`briefs?view=batch&timeZone=`；比较 dayKey、brief 卡片数 vs batch count、今日到期任务 batch 归属；另对 `briefDayFormatter/briefDayRange` 做跨 23:59→00:01 纯函数边界（上海/LA/UTC）。

**before（FAIL）**：

| tz（now 2026-12-14T20:37Z） | expectedDayKey | tck dayKey | batch dayKey | brief morning | batch count |
|---|---|---|---|---|---|
| Asia/Shanghai | 2026-12-15 | 2026-12-15 | 2026-12-15 | 今天 1 件事：带豆包去洗澡 | 28 |
| America/Los_Angeles | 2026-12-14 | **2026-12-15**（忽略 tz） | 2026-12-14 | 同上（未变） | 28 |
| UTC | 2026-12-14 | **2026-12-15** | 2026-12-14 | 同上 | 28 |

before：A 的 `dueAt=2026-12-15T09:00Z` 在 LA/UTC 的 12-14 batch 仍被算成员（expectedMember=false, actual=true）；brief 1 vs batch 28；tck 3 vs batch 28。helper 边界 PASS。

**after（820647f1，4/4 PASS）**：
- SH：tck=12-15、batch=12-15、brief.businessDate=12-15（mode=fixed-Shanghai）；LA：tck=batch=brief=**12-14**；UTC：全 **12-14**（per-tz）。
- brief morning `今天 1 件事：带豆包去洗澡。`（counts.cards=1）== batch.count **1**（三档一致）；`tck/today` SH 3 张（上海今日卡包），LA/UTC 12-14 无卡包 items=[]（不跨日借卡）。
- due 归属：`batch.timeZone` 声明 + dayKey 基准：SH 12-15 → expected true/actual true；LA/UTC dayKey 12-14、dueLocalDay 12-15 → expected false/actual false → **PASS**。
- helper 跨零点：SH 15:59:59Z→12-14 / 16:00:01Z→12-15；LA 07:59:59Z→12-13 / 08:00:01Z→12-14；UTC 23:59:59Z→12-14 / 00:00:01Z→12-15；range 含 at → PASS。
- 局限：未改服务器时钟/TZ env；未做 23:59 写入→00:01 读取的端到端写读（只 API tz 参数 + helper 纯函数 + A1 `--now` 变体）。

---

## 6. 审计 allowlist 复核 + 红证 / 新变体（D2/D6）

脚本：`scripts/today-align/verify-v2-audit-variants.mjs`（V2 独立；不改 A1 代码/规则/allowlist）。证据：`v2/after/audit-variants.json`、`v2/after/red-proofs-summary.json`、`v2/after/audit-variants-checks.json`；A1 原始 red-proofs 在 `D:\r3tmp\run7\v2-audit-variants\red-proofs.json`。

### 6.1 allowlist 逐条复核（after main `public/**`）：7/7 PASS

| 条目 | 结论 |
|---|---|
| `route-regression-old-prompts` (`public/tomorrow-inspiration.js`) | 理由明确（旧 6 句仅路由回归）；**after 实测 `liveRender=false`、`promptsDefined=true`、`usesSuggestionsApi=true`、`dataTmnPrompt=false`** → 仅在不再渲染时豁免；静态扫描 6 条 applied、0 rejected。**不是未修项塞入**（A4 已改动态） |
| `ob-demo-identities` (`public/js/tomorrow-chat.js`) | 8 处 OB_DEMO/OB_IDENTITIES 命中行，上下文含“演示/示例”，确为 onboarding 演示身份，不进个性化建议；PASS |
| `layout-form-placeholders` (`public/tomorrow.html`) | 10 个 placeholder 均为搜索/表单/输入（搜索对话、记一条新事实、标题、地点、再说一句…），非建议面；PASS |

- 核查：3 条均有 ≥12 字理由；`domain` 全为 `static_surfaces`；文件均存在；无 `files/glob/**` 宽范围；理由中无“未修/待修/暂缓/后置/后续/TODO/known issue”等暗示未修项的词；无其他域（materials/tasks/facts 等）条目；无 allowlist 变更（A1 只有初始 3 条；V2 未改规则/allowlist）。
- 直接扫描 main `public/**`（A1 staticScan）：**0 violations / 6 exemptions applied / 0 rejected**（before 27 的演进：27→A4 S2/S3/S5/S7 后 2 条 TIPS→S6 后 0）。
- 反蒙混测试（变体 `allowlist_live_prompts_rejected`）：把旧 6 句写回 `public/tomorrow-inspiration.js` 并 `PROMPTS.forEach`+`data-tmn-prompt` 渲染 → static_surfaces **6 条 static_prompt 违规、gate fail**（`requiresNotLive` 拒绝豁免）→ allowlist 不能藏 live 旧文案。

### 6.2 red-proofs（9 项）：**9/9 PASS**（clean baseline gate=pass score=100 violations=0；9 项 before 必红→恢复绿；final clean pass）
### 6.3 V2 新变体（不靠固定样例）：**8/8 必红 PASS**（都 gate=fail、命中目标域+期望规则；恢复 clean 已由 red-proofs clean/final 证明）

| 变体 | 注入 | 目标域结果 |
|---|---|---|
| `title_dup_same_due_new` | 新标题 `客户回访纪要` ×2 同截止（非 R6 `交季度报告`） | tasks_hygiene total 3：`duplicate_task_group`+`conflict_due_group`，含两 taskId |
| `title_conflict_diff_due_new` | 新标题 `季度复盘会` ×2 不同截止 | tasks_hygiene total 3：同上 |
| `static_newfile_prompts_chips` | 换文件位置：新 `public/js/tomorrow-v2-variant.js`（非 allowlist）4 条 PROMPTS + 2 data-chip | static_surfaces 6：`static_prompt`+`static_chip`，不被豁免 |
| `fact_wording_variants` | 换措辞：`第3轮验收记录：我的职业是南极科考员`、`我刚替你生成了文件《V2变体.pdf》`、`开发同学在问后端怎么调整`、`演示文稿写了 11 页`、`我替你办成了：完成了《v2变体清单》` + 画像/主动队列 | facts_hygiene 4：`polluted_fact`（meta_test+system_outcome）/`profile_polluted`/`proactive_polluted` |
| `tz_LA_day_mismatch` | 业务日/批次 dayKey=12-14 + timeZone=LA（`--now` 仍是 SH 12-15） | brief_consistency 3：`businessDate_mismatch`+`timezone_mismatch`+`batch_day_mismatch` |
| `tz_boundary_2359_sh` | clean fixture，`--now 2026-12-14T15:59:30Z`（SH 23:59:30） | brief_consistency 2：`businessDate_mismatch`（期望 12-14） |
| `tz_boundary_0001_sh` | clean fixture，`--now 2026-12-15T16:00:30Z`（SH 00:00:30） | brief_consistency 2：`businessDate_mismatch`（期望 12-16） |
| `allowlist_live_prompts_rejected` | 旧 PROMPTS 改回 live 渲染 | static_surfaces 6：`static_prompt`（allowlist 被拒） |

### 6.4 真实 after audit 的说明（重要，勿误用）
- 我在 3834（`v2-after-data`）上直接跑 `audit --owner beta05 --base 3834 --data v2-after-data --authn v2-after-authn.sqlite`：**gate=fail, score=61, 34 violations (P0 24/P1 10), 4 domains fail**：facts_hygiene 2、tasks_hygiene 6、materials_quality 10、cross_reads 16；static_surfaces/routes/brief_consistency/insights_quality/feed_truth/source_truth 均 100。
- **该副本已被 V2 注入/探针写过数据**（A 的 9 条剩余 junk facts；A 的 2 条 `交季度报告`；8 个探针产物 origin 缺失/来源问题；probe 新 doc 等），所以上述 facts_hygiene/tasks_hygiene/materials_quality/cross_reads 违规**不能当作干净 after gate**；需 lead 在干净 after 副本（如 3832 那份或另 fresh copy）复跑 audit。
- 其中可能非 V2 自身的：基线旧产物 `客户提案`（repeated_source / source_manifest_mismatch / unlisted_source_ref / origin_missing / trace_unavailable）与 `带豆包去洗澡 · 周报`（origin_missing / trace_unavailable）；基线任务 `取快递×2` 冲突、`睡觉×2` 重复（after 33 任务里还有）；`交季度报告×2`、`客户提案（客户版）/周报模板` 无关源是 V2 探针产物（可能因测试数据/旧版对比）。请 lead 用干净副本确认哪些是真 after 遗留（尤其旧产物 origin/sources 与基线任务重复组）。

---

## 7. D5 生成内容质量盲评（V2 独立 1–5 分；before → after）

> 对象为产物原文：before `v2/before/all-artifacts-text/`；after `v2/after/all-artifacts-text/`（含 p08 新版 `manual-p08-weekly-new.docx`）。V2 未参与实现；rubric：复读/无关源/缺口/空节/噪声/人话/受众目的感。

| 对象 | before | after | after 理由 |
|---|---|---|---|
| 客户提案 | **2**：6 节里 背景=方案、报价=案例=交付 全复读同一句“客户提案包含报价、案例、交付周期三块内容”；1 缺口；5 源利用低 | **4**：`客户提案 · 框架稿`（VS4HE3Dd）分 3 块+顺序建议，明示“还没填：价格/案例/时长”，请确认 3 项（含下周五截止/周四提醒）；受众/目的感清楚、无复读 | 旧基线 `客户提案 HIroE…` 仍在 after 列表（内容同 before，2 分；属未清理旧产物） |
| 周报 | **2**：固定 weekly 数据/完成/卡点/下周/待补充；2 缺口；来源夹“我周五要交方案…”“给带豆包去洗澡写份…照护安排”（命令句）、“我叫周远…”；复读 | **4**：`本周周报（12/15—12/21）`（manual-p08）只写带豆包 1 件事+家人提醒 3 条+需确认 3 问；无误源/无缺口/像人写 | 旧基线 `周报 k3j2…` 仍在 after 列表（旧模板 2 分）；新版未登记 list（S2） |
| 照护安排 | **4**：`照护清单` 750 字：出门前/到店/回家 24h/分工/异常信号；0 缺口 8 源；分工待填合理 | **4**：`给家人的照护安排` 253 字：这件事/时间/豆包很粘人/家人留意 3 条/需确认 3 问；7 源 0 缺口；无空节 | 比 before 更短、实操细节少（牵引绳/疫苗本/分工等未展开）；未降档但不明显提升，建议补细节（非 S1） |
| 今天的安排页 | **2**：timeline 空（2 缺口）或仅 `12/19 10:00 带豆包`（非今天）；来源含命令句；大面积待补充 | **4**：`今天的安排 · 12月15日 周二`（iqR6Y3su）0 缺口：今天 0 件/过期 2/明天 2/本周后；自陈“任务页还有 15 件没列”；p06 版列 4 过期+3 明天+2 件本周+“交季度报告有两条以哪条为准？” | 真数据、有人话、诚实缺口/口径；小瑕疵：时间换行“10\n00”、提到“还有15件没列”略长 |
| 灵感/点子 | **2**：灵感=静态 6 句与我的数据无关；x9 点子 7 条有依据但非 signals 同源 | **4.5**：空号 3 条 starter（personalized:false，诚实起步）；有任务/记忆→live 3 条，sourceRefs 真（task/fact/conversation），数据变则变；“被检索的记忆”被我注入后仍被 A2 归 user_fact → 出现“围绕「被检索」…”（S2，源于分类非 A4） | 路由全 composer chat/合法；x9 点子仍 LLM 好内容 |
| 照见 | **2**：candidates 被“我是做什么工作的/我平时爱喝什么/我住在哪个城市/我睡得好不好/你好”刷屏；hot “被检索的记忆225”；bundles ×32 | **3**：`insight/candidates` 仅 1 条真主题「客户提案三块报价案例交付周期」，`insights` 空（诚实），`insight-board` 0 命中；**但 `insight/hot` 仍有 被检索的记忆225/你好6/我睡得好不好5/把的安排做成可视化页4/我是做什么工作的4，`insight/bundles` 仍 被检索的记忆×32** → 照见页 live 读口未清完，<4 | **S1 残留**；需 A5 把 hot/bundles 也走事实/事件质量过滤或重建派生 |
| 记忆画像 | **2**：summary 写 GA26 测试员…照护清单；about-me 8 条“我替你办成了…”；facts 70 中 19 junk | **4**：curate 后 facts 95 全带 factKind、junk 0；`memory/summary` 后台重写 fresh 后 0 污染（`你叫周远…豆包/豆丁…产品评审…Rust…`），about-me 无“我替你办成了”；真实事实保留 | 新号注入后 summary 也只写豆包/产品评审（0 污染）→ 过滤生效 |

---

## 8. 发现清单（S0 / S1 / S2）

### S0（数据错/串号/越权/泄露/无法完成）— before：0；after：**0**
- 越权矩阵前后全过；匿名 401；跨账号 0 泄漏；无密钥泄漏；旧产物 owner 200/anon 401/B 404；三方 ownerId 不同。

### before 基线 S1（均已在 after 修复/转绿，除标注残留）
1. `baseline_pollution`（8 读口命中；19 junk facts）→ **after 基本修复**：facts junk 0、summary fresh 0、candidates/insights/proactive 干净；**残留 S1**：`insight/hot`、`insight/bundles`、`tck_batches` 历史卡 GA26（见下）。
2. `baseline_brief_vs_batch`（1 vs 28）→ **after 修**：1==1==1，三时区一致。
3. `injected_pollution_leaks`（summary/hot/proactive + 材料源）→ **after 部分修**：summary 干净、材料无测试源；**残留 S1**：proactive 1 条「虚构事实」+ hot「我平时爱喝什么」。
4. `probe_p04_todo_plan`（误建任务）→ **after 修**：文档《产品评审 · 待办计划》不落 task，intent/文档一致。
5. `probe_p14_report_template`（原始报错）→ **after 修**：《周报模板》文档，无 raw error。
6. `timezone_inconsistent`（tck 忽略 tz、LA/UTC 归属错、brief 1 vs 28）→ **after 修**：4/4 PASS。
7. `duplicate_conflict_not_flagged`（无提示）→ **after 修**：hygiene + tasks/quality marks + briefs/detail。

### after@820647f1 残留 → after2（c4323506）复核状态
**S1-A（重要发现泄虚构事实）→ after2 已修复（复核 PASS）**：after@820647f1 新号 A 注入后 `proactive/inbox` 含 `…虚构事实：我住在火星的陨石坑…`；after2 新号 D 同法注入（10 污染+2 真实，`meta_test×4/system_outcome×1`），tick `evaluated:2, queued:2`，inbox 仅 2 条真实（产品评审、豆包），**0 污染 marker**。证据 `v2/after.json#injection`（旧）、`v2/after2/recheck.json`（新）。
**S1-B（照见 hot/bundles 泄测试题）→ after2 已修复（复核 PASS）**：after@820647f1 beta05 `insight/hot` 有 被检索的记忆225/你好6/我睡得好不好5/把的安排做成可视化页4/我是做什么工作的4，`insight/bundles` 被检索的记忆×32；after2 复读：hot/bundles/candidates/proactive 全 **0 污染 marker**（hot 顶部为 老婆×2/提醒我交方案/给带豆包去洗澡写周报…；bundles=[]）；新号 D 同样 0 命中。证据 `v2/after2/recheck.json`。
**S2（after@820647f1 留存，after2 未逐项复验）**：
- 基线 `tck_batches` 往期 2026-12-12 evening 卡 `会议主题是GA26界面测试` 仍在（今日 tck 3 张干净；历史归档未清）。
- 含「验收」的真实工作任务（`把V2验收清单发给王总`）被当测试任务 → 不进 suggestions（干净标题任务/新记忆都正常反映，见 §2.2 补充）→ 请确认过滤仅针对测试事实/种子任务，不误伤真实工作标题。
- 新号 A 建今日到期任务后 `tck/today` 仍 0 items（未失效/未重生成）；beta05 今日 3 张预生成。
- 探针 p08 新版周报 `s0vrQ9LU…` 下载 200/2577B，但不在 `/api/tomorrow/artifacts` 列表（listed=false；列表仍旧 k3j2 weekly）→ **weekly 新版本登记**仍残余（after2 ART-3 只修了 origin 保留：新产物 origin=chat.document/chat.visual；旧 2 条 origin=null）。
- 旧基线产物 `客户提案`/`周报` 仍是旧模板（origin=null），被 after audit 报 repeated/unrelated/origin 等；待 lead 决定归档/回填。
- `memory/summary` after 首次读 `state=none`，需页面/轮询触发生成（我轮询后 fresh 干净）；首屏可能短暂空态（A2/A5 可考虑同步/预热）。
- 管理端 `/admin/params` 仍非 200（P1-D 后置，不阻内测）。

### 8.1 最终残余清单（Gate 未达；V2 确认 + lead/V1 列出）
**V2 本轮独立确认（after2 后仍存）**：
1. `weekly 新版本登记`：p08 新版周报（`s0vrQ9LU…`，下载 200/2577B）不在 `/api/tomorrow/artifacts` 列表（listed=false）→ 材料面板不可见/不可追溯。
2. `旧产物模板`：基线 `客户提案`/`周报` 仍为旧模板内容（复读/缺口2/无关源），且 origin=null（仅新产物有 origin）；旧 `客户提案` sources 语义在 audit 被报 repeated/unrelated/source_manifest_mismatch 等（干净副本待 lead 复核）。
3. 基线往期 `tck_batches` 历史卡仍含 `GA26界面测试` 一条。
4. 含“验收”的真实工作任务被测试规则过滤（不进 suggestions/tasks hygiene 可能标 test）→ 过滤口径过宽风险。
5. 新号新建今日任务后 `tck/today` 不重生成（0 items；S2/设计口径）。
6. `memory/summary` 异步生成（首读 state=none）；`/admin/params` 非 200（P1-D 后置）。
**lead/V1 列出、V2 未逐项独立复验（如实列入残余，Gate 未达）**：记忆页 system_outcome、通知旧测试、tasks UI 无提示（API 已有 hygiene，UI 待接/待验）、客户版待补、星期时区、U2 复盘/重要发现、动态标签、全景字段。
**结论**：after2 已关闭 V2 的 2 个 S1（重要发现虚构事实 / 照见 hot·bundles）；但按最终残余清单（含 V1 走查与上述未清项），**最终 Gate 未达**，不建议按“全绿”收口；以 lead 最终报告为准。
**S2（after）**：
- 基线 `tck_batches` 往期 2026-12-12 evening 卡 `会议主题是GA26界面测试` 仍在（今日 tck 3 张干净；历史归档未清）。
- 含「验收」的真实工作任务（`把V2验收清单发给王总`）被当测试任务 → 不进 suggestions（干净标题任务/新记忆都正常反映，见 §2.2 补充）→ 请确认过滤仅针对测试事实/种子任务，不误伤真实工作标题。
- 新号 A 建今日到期任务后 `tck/today` 仍 0 items（未失效/未重生成）；beta05 今日 3 张预生成。
- 探针 p08 新版周报 `s0vrQ9LU…` 下载 200/2577B，但不在 `/api/tomorrow/artifacts` 列表（listed=false；列表仍旧 k3j2 weekly）→ 新版未登记/材料面板不可见，请 A3 确认。
- 旧基线产物 `客户提案`/`周报` 仍是旧模板且被 after audit 报 repeated/unrelated/origin 等（是否由 curate 归档/回填由 lead 定；新生成路径已好）。
- `memory/summary` after 首次读 `state=none`，需页面/轮询触发生成（我轮询后 fresh 干净）；首屏若直接读可能短暂空态（A2/A5 可考虑同步/预热）。
- 管理端 `/admin/params` 仍非 200（P1-D 后置，不阻内测）。

---

## 9. after 复跑记录（3834 · 820647f1）

- 端口/副本：`http://127.0.0.1:3834`，`D:\r3tmp\run7\v2-after-data`（A2 curate 后）+ `v2-after-authn.sqlite`；`V2_CODE_DIR=C:\Users\Administrator\Desktop\Today-H5-Prototype`。
- 主段：**28/32 PASS**；失败：`baseline.beta05_pollution`（残 insight_bundles/insight_hot/tck_batches）、`inject.junk_filtered_from_personal`（残 insight_hot/proactive_inbox）、`realtime.tck_reflects_new_task`、`realtime.suggestions_reflect_new_task`（补充 C 测试：干净标题任务 PASS）。
- 探针：**14/14 PASS**，0 草案/0 raw 错/0 误建 task；模板截胡解除（template=null）；gaps=0。
- 越权：**全 PASS**（19 deny / 22 列表 / 10 伪造 / 旧产物 / admin / 无密钥）。
- 时区：**4/4 PASS**（固定上海/跟随 tz 两种自洽口径均通过；due boundary 正确）。
- 重复冲突：**PASS**（hygiene + tasks/quality review marks）。
- 材料/工作记忆/纠正/删除/重登：**PASS**（artifact `s1pau…` gaps0/links 全）。
- allowlist/红证/变体：**7/7 + 9/9 + 8/8 PASS**；`static_surfaces` 实测 0 violations/6 applied/0 rejected。
- 真实 audit（3834 已注入副本）：gate fail 61/34 violations — **被 V2 注入/探针污染，不作干净 after gate**；需 lead 在干净 after 副本复跑。
- 是否仍有 S0/S1：after@820647f1 **S0=0；S1 残留 2 项（S1-A、S1-B）**；其余 S2 见 §8。

### 9.1 after2 复核记录（`c4323506`，3834 重建重启；同 v2-after-data/authn，保留注入数据）
- 代码 HEAD：`c4323506 fix(today-align): V1/V2 after S1 回炉——brief 路由登记+hero 同源实时快照；照见 hot/bundles/proactive 质量闸（虚构事实/memory-inject/测试题）；artifacts 列表保留 origin；p5 manifest 4783`。
- S1-A：新号 D（`v2d-*`）注入 10 污染+2 真实 → factKind：meta_test×4 / system_outcome×1 / preference×1 / user_fact×3 / event×1 / commitment×2；tick evaluated 2/queued 2；proactive inbox 仅 2 条真实 → **PASS**。
- S1-B：beta05 hot/bundles/candidates/proactive 0 污染 marker（bundles=[]）；新号 D hot/bundles/candidates/insights 0 污染 → **PASS**。
- artifact origin：11 条中 9 条有 origin（chat.document/chat.visual），旧 `周报 k3j2…`、`客户提案 HIroE…` 为 null → 新产物 PASS，旧产物列残余。
- allowlist/red-proofs/变体（c4323506）：**8/8 checks + 9/9 red-proofs + 8/8 变体 PASS**（`v2/after2/audit-variants.json`）。
- 未重跑：14 探针/时区/越权全量（after@820647f1 已 PASS；after2 仅改过滤+origin，风险低）；按 lead 要求快速定点复核。
- 是否仍有 S0/S1：**S0=0；V2 的 2 个 S1 已关闭**；但按 §8.1 最终残余清单（V1/lead 列出的记忆页 system_outcome、通知旧测试、tasks UI 无提示、客户版待补、星期时区、U2 复盘/重要发现、动态标签、全景字段 + V2 确认 weekly 新版未登记/旧产物模板等）**最终 Gate 未达**，如实列残余。

---

## 10. 证据文件

| 文件 | 内容 |
|---|---|
| `v2/before.json` / `v2/after.json` | before/after 主段完整证据（baseline/injection/realtime/duplicate/memorymat/delete/timezone/authz/checks/findings） |
| `v2/before-checks.json` `v2/after-checks.json`（+ findings） | 32 项 checks / findings（before 9 FAIL / after 4 FAIL） |
| `v2/before-probes.json` / `v2/after-probes.json` | 14 条探针（composer/intent/tools/reply/artifacts/savedArtifacts/判据） |
| `v2/before/` `v2/after/` | 各读口原始 JSON、`injection-*`、`realtime-*`、`delete-*`、`artifacts/`、`baseline-summary-after-wait.json` 等 |
| `v2/before/all-artifacts/`+`-text/`；`v2/after/all-artifacts/`+`-text/` | 产物原文与文本（before 14 / after 11+manual p08；D5 盲评） |
| `v2/after-probes/artifacts/` | after 8 个新生成材料（p01/p02/p04/p05/p06/p07/p09/p14） |
| `v2/after/supplement.json` | 新号 C：suggestions 空→任务→记忆 反应；p08 新版 listed=false 核查 |
| `v2/after/audit-variants.json` + `red-proofs-summary.json` + `after-audit-variants-checks.json` | allowlist 逐条/红证 9 项/V2 8 变体/真实 after audit（含污染说明） |
| `v2/after2/recheck.json` | after2 定点复核（S1-A proactive、S1-B hot/bundles、artifact origin、新号 D 注入 factKind/tick/inbox） |
| `v2/after2/audit-variants.json` + `v2/after2-audit-variants-checks.json` | after2（c4323506）allowlist 8/8 + red-proofs 9/9 + 8/8 变体 PASS |
| `scripts/today-align/verify-v2-redteam.mjs` `verify-v2-capture-artifacts.mjs` `verify-v2-audit-variants.mjs` | 可复跑脚本 |
