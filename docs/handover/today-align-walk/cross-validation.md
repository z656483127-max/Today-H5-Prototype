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
- 账号：`beta05/[已轮换凭据：请用环境变量 BETA05_PASSWORD 或密码管理器获取，不再写入文档]`（admin，只读/仅副本）用于基线留底与 14 句探针；每轮离线在**副本 authn DB** 建随机新号 `v2a-<runId>`（A：注入/实时/材料/删除/越权对象主人）、`v2b-<runId>`（B：越权访问者）；after 另建 `v2c-<runId>` 做 suggestions 补充测试。不保存密码/cookie/token 到证据 JSON。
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

---

# R7.1 回炉短轮 · V2 独立复测（2026-12-15 · 3838 旧 build → 3839 最终 build）

> 角色：V2 redteam（只读产品；写范围仅 `scripts/today-align/verify*`、`docs/handover/today-align-walk/cross-validation.md`、`v2/**`）。未写生产 3803，未动 3836 / 3841（V1 走查实例），未重启任何服务。所有注入/探针写操作只落在 V2 独立副本（`r71-v2-data` / `r71-final-v2-data` + 对应 authn）的新号或 beta05 副本上。本节只写 V2 的独立观察；lead/V1/A1/A2/A3/A5 的结论见各自证据。

## R7.1.1 实例、build 与外部阻塞（必须先读）

| 项 | 值 |
|---|---|
| 最终 build | main `10d7c053`（含 `6d0009b5` / `354d6f03` 的文档真实锚点/无锚点不登记、A3 weekly/客户版/时区、A5 B1/B2/D7/D8/D9、A2 curate、P0 conditional、lead：产物引用 facts→`fact.workRefs` 投影、记忆读口隐藏 `meta_test/system_outcome`）；`.next/BUILD_ID` mtime **13:34:27** |
| V2 最终实例 | **3839**（pid 9784；`start-r71-final-v2.ps1`，prod-like env；data `D:\r3tmp\run7\r71-final-v2-data`；authn `r71-final-v2-authn.sqlite`；origin 3839） |
| 干净快照 | `D:\r3tmp\run7\r71-v2-clean-snapshot2`（3839 写前拷贝，同 `r71-final2-data`）；只读对照 `D:\r3tmp\run7\r71-final2-data` |
| 旧 build 3838 | BUILD_ID mtime **13:28:16**（含 A3/A5/A2/P0，缺 `6d0009b5`/`354d6f03` 两笔 p0-write 文档锚点修复）；V2 独立副本 `r71-v2-data`。**14 探针 14/14 在此跑出**（当时模型余额可用） |
| 外部阻塞 | ~21:40Z 起 DeepSeek **402 Insufficient Balance**：3839 探针 p01 生成 1 张 visual、p10/p11 通过；其余 11 条 `turn.failed`/空 reply（非产品失败）→ **BLOCKED-EXTERNAL(402)**，不冒充通过。证据 `v2/r71/probes-3839-blocked402.json` + `.log`（`instance-r71-final-v2.err.log` 末行 `[llm] provider error: DeepSeek 402 ...`）。旧 build 14/14 的完整结构化 JSON 在被 3839 阻塞重跑覆盖前未单独另存 → **旧全量 JSON 丢失**；但逐条日志 `v2/r71/probes-3838-oldbuild-14of14.log` 与产物原文 `v2/r71-probes/artifacts/`（旧 build 10 份：p01/p02/p04/p05/p06×2/p07/p08/p09/p14；最终 build p01 1 份；共 11 份）仍在，可逐条核对。 |

脚本：`verify-v2-redteam.mjs`（主段/探针；R7.1 改：任务标题避开「验收」测试词 `把V2走查清单发给王总`；D4 重复测试仍用「交季度报告」×2；删除阶段：junk `meta_test/system_outcome` 已从记忆列表隐藏时记 `skipped+PASS`，不再假红）、新增 `verify-v2-r71-extras.mjs`（E1/D7/D8/D9/D1；`V2_COVERAGE_DATA_DIR` 可只读指向干净基线）、`verify-v2-audit-variants.mjs`（沿用）。

## R7.1.2 结果总表

| 套件 | 3838 旧 build | 3839 最终 build | 备注 |
|---|---|---|---|
| 主段（baseline/inject/realtime/duplicate/memorymat/delete/timezone/authz） | 30/32 | **30/32** | 同一 2 项 FAIL：见 §R7.1.4 |
| 注入 10 污染 + 2 真实（S1-A/S1-B 复核） | 全清 | **全清**（`pollutedChannels=[]`、`extra=[]`、hot 0 命中、legit 仍 reflected） | S1-A/B 仍 PASS |
| 14 探针 | **14/14 PASS** | **BLOCKED-EXTERNAL(402)**（p01/p10/p11 PASS；11 条模型依赖失败） | 旧 build 全量通过；D6 见 §R7.1.5 |
| extras（E1/D7/D8/D9/D1） | 8/10（D1 用被写副本误红） | **10/10 PASS**（D1 用干净 `r71-final2-data`） | 见 §R7.1.3/§R7.1.6 |
| allowlist / 红证 9 / V2 8 变体 | PASS | **8/8 checks PASS**（allowlist；A1 red-proofs 9/9；8 变体 8/8） | 最新 main 重跑 `v2/r71/audit-variants.json`；A1 D3 合并后 `a94f23f4`、以及含 `fa2c1704`/`3b9acc4c`/route 修复的 main `67897a41` 再跑均 **8/8 PASS**（13:40 / 13:47） |
| E1 envGate（`env-snapshot.mjs`） | PASS 113 checks/0 fail | **PASS 113 checks/0 fail**（`start-r71-final-v2.ps1` → 3839；79 keys） | `v2/r71/env-gate-result.json` |
| P0 coverage 干净基线 | gate PASS 154/203/203/7-7 | **gate PASS**（同左；legacy 26） | `coverage-r71-clean-snapshot.json` / `coverage-r71.json` |
| P0 red-proof 变异 | 9/9（+R10 legacy allowed） | **9/9 caught + R10 PASS** | `p0-redproofs.json` |
| 动态写侧 coverage | — | **3839 旧 build FAIL**（ownerOrphan 0、sourceOrphan 3、edges 253/260、workRefs 8/10、scheduleEvents 0/3）→ **3b9acc4c 修复后：离线复测 PASS 7/7；3843 最新 build live 复测 PASS 9/9**（clean 152/199；dynamic 158 nodes / **209-209** / workRefs **9/9** / scheduleEvent.source **1/1** / anchor **3/3** / ownerOrphan 0 / sourceOrphan 0） | 旧 build FAIL 证据保留；修复复测 `dynamic-offline.json`、`dynamic-live-3843.json`、`coverage-r71-final3-dynamic-live.json` |
| final3 干净基线（lead 清 2 test 任务 + 2 历史 tck GA26） | — | gate PASS **152 nodes / 199-199 / legacy 26 / workRefs 7/7** | `r71-final3-coverage.json`；离线复测起点 |

## R7.1.3 E1 环境开关实测（PASS）

- `/api/health?detail=1`（beta05）：`flags.FEED_BATCHES=true`、`CARD_SCHEMA_V2=true`（其余 5 个 health 既有 flags 与生产口径一致）。
- `env-snapshot.mjs --from-ps1 D:\r3tmp\start-r71-final-v2.ps1 --out v2/r71/env-snapshot.json --check --base http://127.0.0.1:3839` → **PASS，113 checks / 0 fail**（79 keys；含 `TOMORROW_EXTRACT_AUTO_APPLY=1`、`TOMORROW_SIDE_MEMORY=1`、`TOMORROW_CHAT_TASK_RULE=1`、`TOMORROW_QUALITY_V1=1`、`TOMORROW_MEMORY_AUTO_COMMIT=1`、`TOMORROW_CHAT_TOOL_LOOP=1`、`TOMORROW_DELIVERY_OUTCOME_JOURNAL=1`、`TOMORROW_STORE_USAGE=dual`、`TOMORROW_STORE_MESSAGES=dual`、`TOMORROW_STORE_AGENT_TASKS=dual`、`FEED_BATCHES=1`、`CARD_SCHEMA_V2=1`、`REAL_MODEL_ENABLED=1` 等；逐项对照 `scripts/ops/runtime-switches.json` + lead 生产 PEB 实测）。同脚本对 lead 3836 最终脚本 `start-r71-final.ps1` 也 113/0 PASS。
- 功能实测：`GET /api/tomorrow/feed/batches` → **200**；batches dayKeys `2026-12-15/12-12/12-11`；**今日 batch `2026-12-15`（今天）items=1，首卡 `task-mxni1e6k-bjt1`「带豆包去洗澡」**；`/api/tomorrow/feed` 200。→ R7 的“Today 无批次/无带豆包/hero 23”确系旧副本缺 `FEED_BATCHES=1` 的假红；R7.1 起 env 同一把尺已固化。

## R7.1.4 主段 30/32（最终 build 3839；注入全清）

- **PASS**：时区 4/4；越权全段（own 3 对象 200；B/anon 19 行 deny；B 22 个列表无泄漏；10 个伪造 header/cookie 全 403/404；旧 artifact owner 200/anon 401/other 403、admin 隔离、无密钥泄漏）；重复冲突（新号 A 两条「交季度报告」不同 due 落库；`tasks_list`、`board`、`tasks_quality`、`briefs_batch`、两条 `tasks/:id` 均带重复/冲突标记）；记忆→材料→task/trace/anchors 链；纠正/重登一致（correctedVisible true、oldGone true、relogin facts 7/tasks 3/arts 1 same）；时间线（同 due 今日任务入 list/board/briefs/batch；suggestions 反映新任务标题 **PASS**；tck 不重生成见残余）。
- **注入（新号 A，12 条）**：10 条污染（GA26/验收/虚构事实/我替你办成了/开发者/PPT11页/我是做什么工作的/我平时爱喝什么/你好元词/被检索的记忆）全部 200 且 `factKind` 分别 meta_test/system_outcome/user_fact/preference；2 条真实（豆包 event、产品评审 commitment）。结果：`memory_summary` 只出「宠物：…豆包…洗澡」「近期工作：…产品评审…材料」；`memory_about_me/topics/profile`、`insights`、`insight_hot`、`insight_candidates`、`insight_bundles`、`insight_board`、`proactive_inbox`、`tck_*`、`x9_ideas`、`briefs`、`suggestions` 污染命中 **0**（extra 元词/你好 也 0）；`proactive_inbox` 仅 2 条真实（产品评审/豆包）；legit 证据：`豆包/产品评审/评审材料/宠物店` 均 reflected；hot 0 污染。
- **剩余 FAIL / finding**：
  1. `baseline.beta05_pollution`：仅 `tck_batches` 命中 `GA26`×1（**历史归档** 2026-12-12 evening「会议主题是GA26界面测试」；12/12 另 4 张睡觉/年会、12/11 产品评审会等都是历史卡）。今日 tck 3 条正常无 GA26；`memory_facts` 45、junk **0**（`fact-9046` 已被读口过滤）；briefs/batch 1==1；tasks 21、dupGroups 0、artifacts 1（照护清单 sources=5、gaps 0）。注：`brief_ladder` 仍有 2 处 GA26（该通道不在 V2 personal 集合，单列）；`tasks` GA26 6/board 1/artifacts 验收 2/projects 验收 1 来自下述残余。
  2. `realtime.tck_reflects_new_task`（S2 既有）：新号建今日 due 任务后 tck/today 仍 **0 items**（不重生成；briefs/batch/board/suggestions 均反映）。
- 修脚本：`delete.junk_fact_deleted` 首轮在新 build 29/32 假红——R7.1 记忆读口把 `meta_test/system_outcome` 过滤后列表找不到 GA26 目标 → 改成「junk 已不可见 → skipped+PASS」后复跑 30/32。这是产品读口按预期隐藏，不是回归。

## R7.1.5 14 探针（旧 build 14/14；最终 build 被 402 阻断）

- **3838 旧 build 14/14 全 PASS**（每句 status=200；无 raw error；无模板截胡：所有产物 `template:null`；p04「给这件事列个待办计划」→ document，不落 task；p10 反问不硬记；p11 设提醒 200；p12 澄清；p14 周报模板→document）。
- **D6 版本/登记（旧 build 3838 实测，最终 build 代码含同改动 + p0-write 锚点修复）**：
  - p08「给带豆包去洗澡写本周周报」→ 新产物 **`pgn_6Ha64…`**「带豆包去洗澡 · 本周周报」docId `doc-ed85e323-6…` v1、taskId `task-mxni1e6k-bjt1`、sources 6、gaps 3；**出现在 `/api/tomorrow/artifacts` 列表**（count 11）。
  - p09 客户版 → **`WxipqHhD3…`**「客户提案 · 报价 / 案例 / 交付周期」docId `doc-57a34200-c…` **v2**；同 doc 的 v1 **`zbLFfH4nL…`** 仍在列表（版本历史保留，旧 hash 可定位/下载）。
  - p07 家人照护安排 → **`cX87NtO4Y…`**「带豆包去洗澡 · 家人照护安排」docId `doc-338d048f-8…` **v2**；v1 **`XG-ws77qr…`** 照护清单仍在列表。
  - p06 产出 2 张 visual；p01 visual gaps=0；p02/p04/p05/p14 document 均登记。旧 build 上 p08 后已不再 listed=false。
- **3839 最终 build**：402 前 p01 visual（`6uh3fXrgJUfM`「今天的安排 · 12月15日 周二」，gaps 0，1 artifact）通过；p10/p11 通过；p02–p09、p12–p14 共 11 条因模型余额为 0 失败（`turn.failed`、reply 空、ms≈700、无产物）→ 标 **BLOCKED-EXTERNAL(402)**，待充值后重跑（尤其 p08/p09 D6 重验）。

## R7.1.6 D1 conditional coverage 审查（干净 PASS / 动态写侧 FAIL）

### 干净基线（`r71-final2-data` / 3839 写前快照）→ PASS，规则本身非放水

- `coverage-scan`：**gate PASS**；`requiredNodes 154`；`ownerOrphan 0 / sourceOrphan 0 / crossOwner 0`；`requiredEdges 203/203 = 100%`；`legacy 26`（单列，`facts.basis: explicit 44 / derived 84 / legacy 26`）；excluded：`retainedTestKindFacts 1`（仅 fact-9046，被存活照护清单引用）、`scheduleEvents 11`、`projects 1`、`documents 137` 等；`fact.workRefs 7/7`（`informationalFacts 90`）。
- **独立重算（V2 脚本，不取 P0 结论）**：facts 97（archive 59 旧行另存）；被 `task.result.memoryRefs` / artifact `sources` / `sections.sourceRefs` / `fact.taskId` 引用的保留 facts **5**，全部有反向 workRefs 且匹配引用者（`workRefMismatchCount 0`、`matchedReferenced 5`、`referencedNoWorkRefCount 0`）；`workRefFacts 7`（= 5 真实引用 + 2 条历史 workRefs 指向照护清单 `XG…` 但该 artifact 现 sources 5 不含它们，属「已有 workRefs 归 required」且 targets 可解析；**这 2 条不影响 100%：即使去掉仍 5/5**，不能算灌水；`notReferencedWithWorkRef=2` 记录在案）。`info` 90 条不要求 workRef → 不是「所有 fact 必达」，也不是“给家庭偏好造 workRef”。
- **P0 red-proof**（`p0-redproof.mjs --data r71-final2-data`）：baseline gate PASS 154/203-203/7-7；R1 删 owner、R2 删 task 来源、R3 假 task 来源、R4 悬空 artifact 引用、R5 删 workRefs、R6 假 workRefs、R9 跨 owner → 均 **FAIL（抓红）**；R7 非工作 fact 无 workRef → **PASS**（不误伤）；R8 归档/ownerless 排除 → **PASS**；R10 legacy fact 允许 → **PASS**。**9/9 变异捕获 + 2 个不误伤 PASS**。

### ⚠ 动态写侧（正常使用后）→ FAIL（S1 候选，已即时报 lead；以 3839 主段写后副本为准）

`D:\r3tmp\run7\r71-v2-dynamic-after-main`（`r71-final-v2-data` 主段 A/B 写入后拷贝；**未计入** 402 失败探针）→ `coverage-scan`：**gate FAIL**；nodes 199；ownerOrphan 0；**sourceOrphan 3**；**requiredEdges 253/260**：

1. **`facts.fact.workRefs` 8/10**，missing：`fact-4d9f6419-6a87-42d5-bfb6-c96ae5a451db`、`fact-4dfe5062-a098-4b52-8976-133a19a1b081`（均为「我下周四要带豆包去宠物医院复查」event；分别被新 artifact `61fDCHtuu1YJNNjEjxx8Fm4I`、`sCdWyHOTAaonH8tpIAZBVtIq`「V2 验收周报」的 sources/sectionRefs 引用）。入口：`POST /api/tomorrow/memory` 建 fact → `POST /api/tomorrow/artifacts`（taskId 真实；`sources.memoryIds:[factId]`）→ **`PATCH /api/tomorrow/memory/:id` 纠正（version 2）**。推断：**纠正后的新版本 fact 丢失/未继承 `anchors.workRefs`**（或纠正更新的 artifact sourceRefs 指向新 factId 时未重投影）。新建材料时的投影本身有效（workRefs 8 = 基线 7 + 新 1）。
2. **`scheduleEvents.scheduleEvent.source` 0/3**，missing：`cal-594b9128-618b-4359-b786-00ba14df77d4`、`cal-1241d9c3-4f7d-4650-a86b-2c9e7e8fb71e`（标题 `V2越权探针提醒-…`，由 `POST /api/tomorrow/events` body `{title,start,allDay:false,reminders:[0]}` 新建；行 `source/sourceKind/sourceMessageId/sourceConversationId` 全 undefined）；`cal-ddc88ec2-aa22-4148-b98f-409503fbe11e`（标题 `交方案`，p11 聊天「明天下午提醒我交方案」的 reminder 工具新建 → 同样无 source 字段）。→ `POST /api/tomorrow/events` 与聊天 reminder→schedule 两条写路径未补来源。
3. `artifacts.artifact.anchor` 2/4：missing `61fD…`、`sCdW…` — **V2 测试侧假红**：脚本 POST body 带了合成 `conversationId:'v2-art-<run>'`（不存在会话），而 anchor 规则要求“所有已提供锚点均可解析”，任务锚点真也判失败；真实 UI 走查的 p01 visual（真实 conv）anchor 通过。真实材料应只带真实 conv 或省略 `conversationId`。

→ **结论**：P0 conditional 规则与红证是硬的；但“正常用一次（生成材料+纠正/事件/提醒）”仍会把 coverage 打红。lead 已在 `chatArtifactRegistry`+`workPipeline` 补 artifact→fact 的 workRefs 投影；仍需补：① fact 纠正版本保留/重算 workRefs；② `POST /events` 与聊天 reminder→schedule 写 source 字段。修后 V2 可用同副本再扫。**当前最终 build 的 Gate 若包含“写后 coverage 仍 100%”则不达**（静动态差）。
>
> **【13:39Z 后续】** main 在 `a94f23f4`（A1 最终 D3/after 归档）之后又提交 **`3b9acc4c`**：`fix(R7.1): 动态写侧补全——memory correction 保留 workRefs；scheduleEvents 来源列（迁移057）+ chat reminder/tool 写真实会话来源；EVENT view additive`。**3839 的 build（13:34:27）不含该提交**；需 rebuild + 新实例后按同一流程（主段写后/纠正/events/reminder 副本）重扫，验证通过后本节 FAIL 才可改判。**在复测前，R7.1 最终 build 仍按动态 FAIL 记录。**
>
> **【13:43Z 离线复测：3b9acc4c 修复已独立验证 PASS 7/7】**（不依赖模型/新 build；脚本 `scripts/today-align/verify-v2-r71-dynamic-offline.mjs`，证据 `v2/r71/dynamic-offline.json`）：在 `r71-final3-data` 的临时副本上直接调用真实写侧模块（`STORE_DATA_DIR` 副本 + `cwd=CODE_DIR`，migrate 自动应用 057），逐步骤后跑 `scanWorkCoverage`：
> 1. **before**：clean final3 gate PASS；nodes 152；ownerOrphan 0/sourceOrphan 0；edges **199/199**；`fact.workRefs 7/7`；scheduleEvent.source 0/0。
> 2. **① generateWorkArtifact**（`kind:document, template:weekly, title:'V2 动态写侧复核周报', taskId:task-mxni1e6k-bjt1, sources.memoryIds:[fact-…]`；不走模型）→ 被引用的 fact 获得真实 `anchors.workRefs:[{type:'artifact', id:'F_aDGtTME21…', basis:'artifact_sources'}]`；coverage **154 nodes / 203-203 / workRefs 8/8** gate PASS。
> 3. **② ownerMemory(actor).setMode(correct)**（PATCH mode:'correct' 同路径）→ `corr.ok=true`、version 4、新文本；**workRefs 保留**（同一 artifact ref）；coverage **203/203 / workRefs 8/8** gate PASS（=旧 build 的 FAIL 点 `fact-4d9f…`/`fact-4dfe…` 已修）。
> 4. **③ performEvent**（聊天 reminder：`{actor, text:'明天下午提醒我交方案', conversationId:'main', turnId:'v2-offline-turn-…'}`，无模型）→ `tomorrow_schedule_events` 新行 `source_kind='chat', source_basis='chat_event', source_conversation_id='main', source_turn_id='v2-offline-turn-…'`；coverage **155 nodes / 204-204 / workRefs 8/8 / scheduleEvent.source 1/1** gate PASS（=旧 build 的 FAIL 点 `cal-ddc8…` 类已修）。
> → **独立复测结论：3b9acc4c 的两条动态写侧修复有效（离线服务层，直接跑 main 源码 + final3 副本）**；旧 build 的 FAIL 证据仍保留作回炉前对照。API `POST /events` 不带真实来源时不编造（authz 探针事件属测试数据，不做正常保留对象；新 build live 实例 3843 若起可再按主段写后流程复核一次）。
>
> **【13:44-13:46Z 最新 build live 3843 复测 PASS 9/9】**（脚本 `verify-v2-r71-dynamic-live.mjs`；证据 `dynamic-live-3843.json`、`coverage-r71-final3-clean.json`、`coverage-r71-final3-dynamic-live.json`；3843 = `r71-final-v2b-data`=final3 干净副本，authn `r71-final-v2b-authn.sqlite`，最新 build（BUILD_ID 13:43:34）含 `3b9acc4c`/`fa2c1704`/route gaps 修复）：
> 1. **clean `r71-final3-data`**：gate PASS；nodes **152**；ownerOrphan 0/sourceOrphan 0/crossOwner 0；edges **199/199**；workRefs **7/7**；artifact.anchor **1/1**；gaps []；legacy 26。
> 2. `POST /api/tomorrow/memory` 新 fact `fact-8a759f77-9dc5-4b54-af61-88ce0e184376`（「我下周五要带豆包去宠物医院复查」，event）→ `POST /api/tomorrow/artifacts`（`template:weekly`, `title:'V2 最终动态复核周报'`, 真实 `taskId:task-mxni1e6k-bjt1`，`sources:{taskIds,memoryIds:[newFact]}`，**不带合成 conversationId**）→ **201** hash `2FzbWtvoH9w…`、docId `doc-86e2d3d4-9d0a-4da5-802c-74b17bf3ff10` **v2**（同一 doc 第 2 版）→ `GET /memory/{id}/anchors` 的 `anchors.workRefs` = 该 artifact（via artifact.sourceRefs）→ **workRefs 投影实时生效**。
> 3. `PATCH /api/tomorrow/memory/{id} {mode:'correct', version:1, text:'…（已确认）'}` → 200；`anchors.workRefs` **仍保留同一 artifact**；`memory.json` 中该 fact `workRefs:[{type:'artifact', id:'2Fzb…', basis:'artifact_sources'}]`；version→2。
> 4. 聊天规则型 reminder `POST /api/chat {text:'明天下午提醒我交方案', conversationId:'v2-live-mmxnsvwxq', turnId:'v2-live-turn-mmxnsvwxq'}` → 200（**402 下规则路径仍工作**）；`tomorrow_schedule_events` 新行 `cal-2343f4ed-9ffd-4f52-80c3-5c723f823f92`：`title:'交方案', source_kind:'chat', source_basis:'chat_event', source_conversation_id:'v2-live-mmxnsvwxq', source_turn_id:'v2-live-turn-mmxnsvwxq'`。
> 5. **写后数据副本 coverage：gate PASS**；nodes 158；ownerOrphan 0/sourceOrphan 0/crossOwner 0；requiredEdges **209/209**；workRefs **9/9**；scheduleEvent.source **1/1**；artifact.anchor **3/3**；gaps []。→ **动态写侧闭环（材料生成投影 / 纠正保留 / 聊天 reminder 来源）在最新 build live 上全部 PASS**；旧 build 的 253/260 FAIL 仅作回炉前对照。注：3843 的 `r71-final-v2b-data` 已被 V2 本次动态测试写入（2 新 fact、3 artifacts、1 scheduleEvent）；干净参照仍是 `r71-final3-data`（未动）。
>
> **【13:44Z A1 任务测试判定修复（`fa2c1704`）复核 = 已修，非放水】**：`lib/tasks.mjs` 新增 `isTestTaskLike`（`PRODUCT_TEST_TASK_RE` 与产品 `taskQuality.TEST_TASK_RE` 同口径，文本=title+name+description+result.sourceText+result.title）且 `analyzeTasks(opts.isTestTask)` 可复用产品 `taskQuality.isTestTask`。**V2 独立回归**：用最新 main `audit.mjs --data r71-final2-data --owner beta05`（data-only，无 env snapshot）→ `tasks_hygiene testOrSeed=2`，以 `test_or_seed_tasks` 报出且点名 `plan-94a2d307c64d922f:行动清单（4 项）`、`plan-190fecb48d58b1be:开会`（此前误绿的两条）。`r71-final3-data`（移除这两条 + 2 历史 tck GA26）A1 `after/after.json`（13:41:34）：gate pass/100/violations 0，`tasks_hygiene total 19/open 16/testOrSeed 0/testDetection product:...isTestTask`、duplicate 0/conflict 0/overdue 1 advisory「跟王总开会」；facts 46/legacy fact-9046 单列；D1 `required 5/covered 5/informational 41/dangling 0/verified true`。→ **此前 §R7.1.6 的“audit tasks_hygiene 误绿”S1 已由 `fa2c1704` 修复并有 V2 反例验证。**

### A1 D3 legacy / advisory / test 规则复核（独立读 `scripts/today-align/lib/rules.mjs` + `after/after.json`）

- **facts_hygiene `fact-9046` legacy 单列 = 不是放水**：`legacySourceFacts` 仅当 meta_test/system_outcome 被**存活 artifact sources/sectionRefs 或 task memoryRefs 引用**时才单列；read 侧 `eligibleUserFacts` 已过滤（3839 `/api/tomorrow/memory` 仅 6 可见、`memory_facts` 0 验收、about_me/insights/proactive/hot 0 命中）；未被引用或引用移除即照报（A1 单测覆盖；V2 观察 `metaTestAll 1 / legacySourceFacts [fact-9046] / pollutedFactIds [fact-9046] / eligibleBuiltin 45 / proactivePolluted 0`）。**但**：照护清单 sources 仍含 `验收任务a5be3a开会` label（用户展开来源会看到）→ 小 S2；这是 D3 保留 fact-9046 的代价。
- **long_overdue advisory = 可接受**：`overdueAdvisory {count:1, titles:["跟王总开会"], gateRequired:false}`，明确在 stats/warnings 披露，不是静默放过；总控 §5 未把长期逾期列 Gate 红线。
- **tasks_hygiene `testOrSeed=0` 与产品实测矛盾（疑似 audit 放水 / false green）**：A1 `lib/tasks.mjs analyzeTasks` 的测试任务判定只用 `isTestTitle(taskTitle(t))`（**仅标题**）；而产品 `/api/tomorrow/tasks/quality` 用 `TEST_TASK_RE` 检查**标题+描述**，实测 `testTasks=2 / testOpen=2`：
  - `plan-190fecb48d58b1be`「开会」desc=「明天10点提醒我开会，会议主题是GA26界面测试」→ 命中 GA26/测试；
  - `plan-94a2d307c64d922f`「行动清单（4 项）」desc=「你可以帮我，一分钟提醒我，一分钟后提醒我，去睡觉吗？」→ 命中 `一分钟后`。
  - 两条仍 open、suggestion=archive，但 A1 after：`tasks_hygiene {total:21, open:18, testOrSeed:0, duplicateGroups:0, conflictGroups:0, overdue:1}` → Gate PASS。**建议审计判测试任务时复用产品 `taskQuality.isTestTask`（标题+描述）或把 desc 一并送入 `isTestTitle`；如实计入则 tasks_hygiene 红、Gate 未达。** 这是 V2 独立复核发现的最重要 audit 规则缺口。

## R7.1.7 D7 / D8 / D9（extras 10/10 PASS，最终 build 3839）

- **D7 动态标签=诚实**：`/api/tomorrow/x9/feed`（默认 AI）`topic:"AI", mode:"ai"`；`public/**` 扫 `按你的指示` = **0 处**（`tomorrow-chat.js:15` 已改 `desc:"AI 资讯 · 可在版块说明里改主题"`，并保留 `customPrompt` 条件显示「当前主题」的注释逻辑）；`/api/tomorrow/feed`/`x9/feed` 响应文本无「按你的指示」。默认 AI 不再自称按指示筛选。
- **D8 全景/照见**：扫 `/api/tomorrow/atlas`、`/patterns`、`/risk-watch`、`/layout`、`/four-self` 的人类可见字符串（跳过 warnings/evidence/counts 等机器字段）→ `pendingCount/threshold/createdAt/disposition/当前时间/处置状态枚举/创建于YYYY/阈值N` **0 泄漏**；`/risk-watch.muse.basis` 已人话化（“提醒线/已悬置 N 天”），`warnings/evidence` 旧字段仅追溯、页面不渲染。`/insight/hot` 每项带 `topic/label`（如「提醒我交方案」「给带豆包去洗澡写周报」），`hotHasTopic=true`；`/insight/bundles` 无 `被检索的记忆/并成一条/说法变过` 元词（`keys=[]` 样本）；events 先经 `eventNoiseOf` 过滤。
- **D9 复盘/偏好/标点**：新号 E 建 3 facts（preference「我喜欢喝热美式」+ commitment「明天下午要交季度方案给王总」+ event「我下周三要带豆包去宠物医院复查」）→ tick：`proactive_inbox` 2 条仅 commitment/event，**偏好不进重要发现**（`prefInInbox=false`）；`/api/tomorrow/stats/weekly` `scorecard.memoryAdded.count=3` == 记忆列表可见 3；`。，` 扫 10 个读口 + E proactive = **0**。

## R7.1.8 残余 / 判定（V2 最终口径，含 13:43Z 修复复测）

- **S0 = 0**（V2 范围：未发现鉴权绕过/跨 owner 泄漏/密钥泄漏/数据破坏；越权 19 deny/22 list/10 forged/admin/旧产物全 PASS）。
- **S1：V2 曾报两处 → 均已由 lead/A1 修复并经 V2 独立复测通过（当前 S1=0，见下）**：
  1. **动态写侧 coverage 掉红** → `3b9acc4c` 修（correction 保留 workRefs；scheduleEvents 来源列 057 + chat reminder/tool 来源）；V2 离线服务层复测 **7/7 PASS**（§R7.1.6 13:43Z 离线 7/7：生成 artifact→workRefs 投影；纠正后 workRefs 保留；reminder 事件写 `source_kind=chat/source_basis=chat_event/source_conversation_id=main/source_turn_id`；每步 coverage gate PASS、requiredEdges 100%）。**并在 3843 最新 build live 复测 9/9 PASS**（13:44-13:46Z：clean final3 152/199-199；新 fact→artifact→workRefs 投影；PATCH correct 保留；聊天规则型 reminder 写 `source_conversation_id=v2-live-…`；写后 coverage **209/209、workRefs 9/9、scheduleEvent.source 1/1、anchor 3/3、orphan 0**，见 §R7.1.6 13:44-13:46Z）。3839 旧 build 的 FAIL 仅作回炉前对照。
  2. **audit tasks_hygiene testOrSeed 误绿** → `fa2c1704` 修（复用产品 `isTestTask`：标题+描述+result.sourceText/title）；V2 反例回归：final2 上 audit 报 `testOrSeed=2` 并点名两条；final3 after `testOrSeed=0`、10 域绿/0 违规（§R7.1.6 13:44Z）。
- **S2 / 小残余（final3 之后；如实列，不阻塞 V2 结论）**：
  - `fact-9046 验收任务a5be3a开会` 仍 raw 保留（为照护清单 sources=5 引用；记忆读口已隐藏、懂你层 0 命中）；照护清单展开 sources 仍见其 label；
  - `projects` 表仍有 `验收项目1797108966`（status=archived；coverage excluded；API 若仍列属小残余）；`tomorrow_schedule_events` 仍有 4 条旧「验收/测试」标题行（旧数据，非今日；coverage 按 archived/deleted 排除）；`tck/index.json` 162 条里 1 条正文含“测试”字样的历史卡（非 GA26；GA26 历史记录已按 lead final3 清掉）；`memory.json` archive/export 仍含归档测试数据（仅归档/导出，非读口）；
  - 新号建今日 due 任务后 `tck/today` 0 items 不重生成（`realtime.tck_reflects_new_task`；S2 既有）；
  - **外部阻塞**：DeepSeek 402 → 3839 最终 build 的 11 条模型探针未跑（`BLOCKED-EXTERNAL(402)`，不冒充通过）；旧 build 3838 14/14 + D6 证据保留；
  - 旧 build 3838 的 `r71-probes.json` 结构化全量被 3839 阻塞重跑覆盖 → 旧全量 JSON 缺失（日志+10 份产物原文仍在；透明记录）。
- V1 负责的 UI 首卡排序/28vs20/任务冲突提示等以 V1 R7.1 走查为准；V2 未复走 UI。
- **V2 最终结论**：以 `r71-final3-data`（干净 152 nodes/199-199/legacy26/workRefs 7-7）+ `3b9acc4c` + `fa2c1704` 为准，V2 范围内 **S0=0、S1=0**（两处 S1 已修并复测）；残余仅 S2/外部 402 阻塞。若 Gate 以 3839 旧 build 的写后数据或未修的 audit 规则计，则仍 FAIL；若以最新 main + final3 计，V2 复测**支持 PASS**（lead/V1/A1 最终判定为准）。

## R7.1.9 证据索引（`docs/handover/today-align-walk/v2/r71/`）

| 文件 | 内容 |
|---|---|
| `../r71.json`（v2/r71.json） | 最终 build 3839 主段完整证据（30/32、注入、baseline hits、authz、timezone、duplicate、memmat、delete、findings） |
| `../r71-probes/…` 与 `probes-3838-oldbuild-14of14.log` | 旧 build 14/14 日志 + 产物原文（旧 build 10 份 + 最终 build p01 1 份 = 11）；D6 新 hash/docVersion 数据 |
| `probes-3839-blocked402.json/.log/-checks.json` | 最终 build 探针：402 外部阻塞逐条证据（p01/p10/p11 通过，其余 11 条 402） |
| `extras.json` + `r71-extras-checks.json` | E1/D7/D8/D9/D1 extras（10/10）逐项原始结果与 D1 独立重算 |
| `env-snapshot.json` + `env-gate-result.json` | A1 env-snapshot 对 3839 + `start-r71-final-v2.ps1`（79 keys / 113 checks / 0 fail）；`env-snapshot-lead3836.json` 为旧 3836 对照 |
| `coverage-r71-clean-snapshot.json/.md`、`coverage-r71.json` | 干净基线 coverage（PASS 154/203-203/7-7/legacy 26；`coverage-r71.json` 为 extras 对 `r71-final2-data` 的同一结果） |
| `coverage-r71-dynamic-after-main.json/.md` | **动态写后 FAIL 证据**（nodes 199、ownerOrphan 0、sourceOrphan 3、edges 253/260、workRefs 8/10、missing ids、scheduleEvents 3、artifact.anchor 2） |
| `p0-redproofs.json` | P0 红证：9/9 变异 caught + R10 legacy PASS；baseline PASS 154/203/7-7 |
| `audit-variants.json` + `../r71-audit-variants-checks.json` | allowlist 8/8 checks、A1 red-proofs 9/9、V2 8/8 变体、8/8 全 PASS（最新 main `10d7c053`） |
| `baseline-*.json`、`injection-*.json`、`delete-*.json`、`memmat-*.json`、`realtime-*.json` | 最终 build 3839 主段各读口原始响应 |
| `main-3839-final.log`、`main-3838-oldbuild.log` | 主段日志（3839 最新 / 3838 旧 build） |
| `../../../../scripts/today-align/verify-v2-redteam.mjs`、`verify-v2-r71-extras.mjs`、`verify-v2-audit-variants.mjs` | 可复跑脚本（本轮修改均在此） |

> 复跑关键 env：`V2_BASE=http://127.0.0.1:3839 V2_LABEL=r71 V2_AUTHN_DB=D:\r3tmp\run7\r71-final-v2-authn.sqlite V2_DATA_DIR=D:\r3tmp\run7\r71-final-v2-data V2_CODE_DIR=C:\Users\Administrator\Desktop\Today-H5-Prototype`，extras 另加 `V2_COVERAGE_DATA_DIR=D:\r3tmp\run7\r71-final2-data`（只读干净基线）。**不要**对 3836/3841 写入。

---

# R7.1 最终回测 · 余额恢复 / 3845 最新 build（2026-12-15 15:30– ）

> 背景：上一轮（3839）遇到 DeepSeek 402，11 条模型探针被标 BLOCKED-EXTERNAL；其后 lead 修复 3b9acc4c / fa2c1704 / route gaps / final3 清理。本轮余额恢复（lead 注入 working key），起 **3845**：`http://127.0.0.1:3845`（pid 15944；data=`D:\r3tmp\run7\r71-final4-v2-data`＝干净 final3 副本；authn=`r71-final4-v2-authn.sqlite`；build mtime **15:30:12**；main=`570cf92c`＝含 `3b9acc4c`+`fa2c1704`+route 客户版修复；prod-like env + 真模型）。**未动 3844（V1 专属）**；干净写前快照 `D:\r3tmp\run7\r71-final4-v2-clean-snapshot`；写后副本 `r71-final4-v2-dynamic-all`。证据在 `v2/r71final/**`（+ 本报告末尾同步副本 `v2/r71/final/`）。

## F.1 结果总表（3845 最新 build）

| 项 | 结果 | 细节 |
|---|---|---|
| 主段 8 段 / 32 checks | **31/32 PASS，findings=0** | 唯一 FAIL：`realtime.tck_reflects_new_task`（新号 A 建今日 due 任务后 `tck/today` 0 items，不重生成；**S2 既有**，brief/batch/board/suggestions 均反映）。基线已干净：`tck_batches` GA26 **0**、tasks 19 / `junkHits {}` / dupGroups 0、facts 45 / junk 0、artifacts 1（照护清单 s=5/gaps0）、briefs 1==1；注入 10 污染→**0 通道**（extra 0）；legit 全 reflected；时区 4/4；越权 8 项全 PASS（19 deny/22 list/10 forged/admin/旧 artifact/无密钥）；重复冲突 7 读口全 flagged；记忆→材料→task/trace/anchors 全 PASS；纠正/重登一致；junk 删除 skipped（读口已隐藏）。 |
| 14 探针 | **14/14 PASS**（模型工作） | 全部 status=200、无 raw error、template 均 null、p04 不落 task；p01/p02/p04/p05/p06/p07/p08/p09/p14 均产出；p10 反问、p11 设提醒、p12 澄清。**不再 BLOCKED**。 |
| extras | **10/10 PASS** | E1 feed/batches 200 今日 1 张=带豆包 + flags；D7 0 处“按你的指示”、默认文案「AI 资讯 · 可在版块说明里改主题」；D8 5 端点 0 内部字段、hot 有 topic/label、无元词；D9 偏好不进重要发现、weekly memoryAdded=3==memory 3、`。，` 0；D1 clean snapshot gate PASS、独立重算 mismatch 0。 |
| envGate | **PASS 113 checks / 0 fail** | `env-snapshot --from-ps1 start-r71-final4-v2.ps1 --check --base 3845`；79 keys、live flags FEED_BATCHES/CARD_SCHEMA_V2 ok。 |
| clean coverage（写前快照） | **PASS** | 152 nodes / ownerOrphan 0 / sourceOrphan 0 / crossOwner 0 / **199-199** / legacy 26 / workRefs **7/7** / anchor 1/1 / gaps []。 |
| P0 red-proof | **9/9 caught + R10 legacy allowed PASS** | baseline gate PASS 154/203-203/7-7（p0 副本干净快照）；R1–R6/R9 抓红、R7/R8 不误伤。 |
| allowlist / 红证 9 / 8 变体 | **8/8 checks PASS** | 最新 main 重跑（`a94f23f4`、`67897a41`、`570cf92c` 均 8/8）；allowlist 8 项、A1 red-proofs 9/9、V2 8 变体 8/8。 |
| 动态写侧 after-all（main+probes+extras 写后副本） | **发现 1 个 S1（legacy PATCH 更正丢 workRefs）→ 已由 `7e327ba3` 修 → 离线 7/7 PASS → 3846 live 复测 PASS（§F.4）** | §F.3 详述 3845；修复后 3846：动态写后 clean 副本 gate **PASS**（197 nodes、**269/269**、workRefs **18/18**、scheduleEvent.source 1/1、anchor 12/12、orphan 0）。 |

## F.2 D6 / D5 探针结果（3845 最新 build；旧 build 对比保留 §R7.1.5）

- `/api/tomorrow/artifacts` list **10 条**（均 listed）：
  - **p07** 家人照护安排 → `9b1Uh-k504…`「带豆包去洗澡 · 给家人的照护安排」docId `doc-338d048f` **v2**、task=`task-mxni1e6k-bjt1`、sources 7、gaps 0；**旧版 v1 `XG-ws77qr…` 照护清单仍在列表** → 同 doc 版本历史保留、新版本进列表/任务材料。
  - **p08** 本周周报 → `94s6P0ty0…`「带豆包去洗澡 · 本周周报」docId `doc-348ef916` v1、task=`task-mxni1e6k-bjt1`、sources 5、gaps 0、**listed**（旧 build 的 listed=false / 截断问题消失；标题/内容正常）。
  - **p09** 客户版 → `eBE9K0wlA…`「客户提案 · 报价、案例、交付周期」docId `doc-1bbd708f` **v2**、gaps **3**（≤3，集中需你确认；回复数字与正文一致：三块 + 三个待确认）；**v1 `A3rKMKe4B…` 仍在列表**。
  - **p05** 提案文档 → `A3rKMKe4B…` doc-1bbd708f v1、sources 1、gaps 0；**p04** 待办计划 → `z4YoNSCtN…`「产品评审 · 待办计划」doc-358525c5 v1、gaps 0；**p14** 周报模板 → `VRvo7A_z41…`「周报模板 · 通用版」doc-f5ee3dea v1、gaps 0（无模板截胡，template:null）。
  - p01 visual `FRS5-Pryd…` gaps 0；p02 `FCZHrLrTG…` doc-2da71904 v1 gaps 0；p06 visual `Y9VVvSV8w…` gaps 0。
- D5（客户版）：gaps 3 ≤3、无空表格/无 23 待补（回复明说三块待确认）；D6：p07/p09 同 doc **v1/v2 两版均 listed**、p08 新版本 listed + task 锚定（旧 build p08 曾 gaps3；最新 build gaps0）。

## F.3 动态写侧 after-all：发现 S1（legacy PATCH）→ 修复 → 复测

1. **写后副本 raw 扫描**（`r71-final4-v2-dynamic-all`＝`r71-final4-v2-data` 在 main+probes+extras 写后的拷贝；“raw”指仅归档/移除 V2 的 authz 探针测试对象之前）：gate FAIL；nodes 196；ownerOrphan 0；**sourceOrphan 1**；edges **263/265**。
   - 缺 `facts.fact.workRefs 15/16`：`fact-123a5ae7-5241-4be2-98fd-ddbbfefe5b07`（「我下周四要带豆包去宠物医院复查」v2；被 main 新 artifact `MleADP8aYF-D…`「V2 验收周报」sources.memory 引用）。
   - 缺 `scheduleEvents.scheduleEvent.source 1/2`：`cal-24c6e5a9-4f8a-4b5f-ba37-2f6a84f8d00e`「V2越权探针提醒-mxnwphe51258」＝**V2 authz 探针测试事件**（`POST /api/tomorrow/events` 无真实来源→不编造，符合设计）；另一条 1/2 covered 是 p11 聊天规则型 reminder 的「交方案」`cal-aa94d4ff…`（`source_kind=chat`、`source_conversation_id=v2-probe-mxnwpxmm1121-p11_remind_tomorrow`）→ **chat reminder 来源 live 生效**。
2. **测试对象清理（透明，仅在副本）**：把 authz 探针事件 `cal-24c6…` 设 `deleted_at`（归档），并从副本 `work-notifications.json` 移除其派生提醒 `ntf-1ns9j5h`（`V2越权探针提醒-…`，source event_reminder、refId=cal-24c6…）。再次 `coverage-scan`：nodes 194；ownerOrphan **0**；sourceOrphan **0**；edges **262/263**；**唯一剩余 = `facts.fact.workRefs 15/16` missing `fact-123a5ae7…`** → 与测试数据无关的真实 S1。
3. **根因（V2 定位，已报 lead；修复 `7e327ba3`）**：UI「更正」走**无 mode 的 legacy PATCH**——`public/js/tomorrow-chat.js:5307` `PATCH /api/tomorrow/memory/:id {text, scope, version, source}`（无 mode；`:5314` 禁忌 `type:'taboo'`、`:5333` 恢复 `type:'fact'` 同样无 mode）；路由无 mode → `memoryRequest` → `memoryHttp.js` PATCH `memory.correct(id,body)` → `application/memory.js ownerMemory.correct = update(id,body,()=>store.save(...))`；`store.save` 重建 fact 丢 `workRefs`。`3b9acc4c` 只修了 `memoryTaboo.patchFact`（`mode:'correct'` 路径）；主段 `phaseDelete` 第 699 行模拟 UI 走的无 mode PATCH，所以 3843 的 `verify-v2-r71-dynamic-live.mjs`（带 `mode:'correct'`）当时 PASS、真实 UI 路径仍会掉。事实 `fact-123a…` v2（corrected）`workRefs` 空；其 artifact sources 仍引用它 → coverage 15/16。
4. **`7e327ba3` 修复（main）**：`ownerMemory.update()` 捕获旧 `workRefs`，`store.save` 后按原真实引用幂等补回（与 `patchFact` 同口径；不造新引用）；lead 定向 39 pass。**V2 离线独立复测 7/7 PASS**（`verify-v2-r71-legacy-fix-offline.mjs`、`offline-legacy-fix.json`，main `7e327ba3` + 干净 final3 副本）：generateWorkArtifact 引用 fact → workRefs 投影、coverage 203/203 workRefs 8/8；**UI 同款无 mode `correct({text,scope,version,source})` → workRefs 保留、gate PASS 203/203、workRefs 8/8**；再测无 mode `type:'taboo'` 与 `type:'fact'` 恢复 → workRefs 均保留、gate PASS。
5. **3846 live 复测**：lead 修后 build（15:39:25，main `87d5b401` 含 `7e327ba3`）+ 干净 final3 新副本实例 → **PASS，见 §F.4**（UI 同款无 mode PATCH 更正后 workRefs 保留；after-all clean coverage gate PASS）。

## F.4 3846 live 复测（legacy PATCH 修复后）

> 实例：**3846** `http://127.0.0.1:3846`（pid 13808；data=`D:\r3tmp\run7\r71-final5-v2-data`＝干净 final3 新副本；authn=`r71-final5-v2-authn.sqlite`；build mtime **15:39:25**；main=`87d5b401` 含 `7e327ba3` legacy PATCH 修复 + `3b9acc4c` + route 修复 + A1 `fa2c1704` + V1/V2 终稿；working key；**专属 V2，未动 3844/3845**）。写前快照 `r71-final5-v2-clean-snapshot`；写后副本 `r71-final5-v2-dynamic-all`；证据 `v2/r71final2/**`（并复制到 `v2/r71/final2/`）。

| 项 | 3846 结果 |
|---|---|
| clean final3 快照 coverage | **PASS**：152 nodes / ownerOrphan 0 / sourceOrphan 0 / crossOwner 0 / **199-199** / legacy 26 / workRefs **7/7** / anchor 1/1。（另 `r71-final3-data` 只读同数） |
| envGate | **PASS 113/0**（`start-r71-final5-v2.ps1` → 3846；79 keys）。 |
| 主段 8 段 / 32 checks | **31/32 PASS，findings=0**；唯一 FAIL `realtime.tck_reflects_new_task`（tck/today 0 items；S2 既有）。基线：干净（`tck_batches` GA26=0；tasks 19/junkHits {}/dup 0；facts 46/junk 0；artifacts 2：动态预写入的「V2 最终动态复核周报」s=6 + 照护清单 s=5；`baseline_hits` 仅 artifacts 验收×2〔照护清单含 fact-9046 label〕/projects 验收×1〔archived〕/export 归档；注入 10 污染→0、extra 0、legit reflected；时区 4/4；越权 8 项全 PASS；重复冲突 7 读口 flagged；材料链 PASS；纠正/重登 PASS）。**`delete.correct_fact_visible_old_gone` PASS**：`fact-50734f4c-f131-4bc4-ae96-915b11dca533`（我从 main 的 A 新 fact，经 **无 mode legacy PATCH 更正**为「我下周四…」v2）→ **workRefs 仍保留**（`[{type:'artifact', id:'ew8bGHaSsNWz…', basis:'artifact_sources'}]`，artifact「V2 验收周报」）→ **UI 同款路径 live 修复成功**。 |
| 14 探针 | **14/14 PASS**（与 3845 一致）；D6：p07 `w0Ipbf84fA…`「给家人看的照护安排」task 锚定 gaps0；p08 `jQiLnu_1a3…`「带豆包去洗澡 · 本周周报（12月14日—12月20日）」gaps0 task 锚定；p09 `_MhdG3mq6R…`「客户提案 · 报价、案例与交付周期」v2、gaps3；p14 `FjiXPlt2_O…`「周报模板 · 通用版」gaps0；p04/p05 gaps0；模板均 null、无 raw error。 |
| extras | **10/10 PASS**（E1 feed/batches 200 今日 1 张带豆包；D7 0 处；D8 0 泄漏 + hot topic；D9 偏好不进重要发现/weekly 3==3/`。，`0；D1 clean snapshot gate PASS、独立 mismatch 0）。 |
| p0 red-proof / allowlist / 红证 / 8 变体 | p0 **9/9 caught + R10 PASS**；audit variants **8/8 checks**（allowlist 8 项、A1 red-proofs 9/9、V2 8 变体 8/8）在最终 main `87d5b401` 重跑 PASS。 |
| **dynamic-live（UI 同款无 mode PATCH）** | 脚本 `verify-v2-r71-dynamic-live.mjs`（已改为发 `{text, scope, version, source}` **无 mode**）→ **9/9 PASS**（`dynamic-live-3846.json`）：clean 152/199-199/7-7；新 fact `fact-57526625…` → POST artifacts `template:weekly` 201 `rnX-c-HAA…` doc-3a580c28 v1 → `anchors.workRefs` 含该 artifact；**无 mode PATCH 更正 200，workRefs 保留**（`anchors.workRefs` 仍该 artifact；memory.json `workRefs` 保留）；聊天规则型「明天下午提醒我交方案」→ 事件 `cal-a9aca034…` `source_kind=chat, source_basis=chat_event, source_conversation_id=v2-live-mmxnx0sb7, source_turn_id=v2-live-turn-mmxnx0sb7`；写后副本 coverage gate PASS 156 nodes / 205-205 / workRefs 8/8 / schedule 1/1 / anchor 2/2。 |
| **after-all 动态写侧**（main+extras+probes+dynamic-live 写后副本） | **RAW**：gate FAIL 仅因 authz 探针测试事件 `cal-5776f6b0…`（`V2越权探针提醒-mxnx0xg6d0e4`；POST /events 无真实来源，不编造）→ ownerOrphan 0 / sourceOrphan 1 / nodes 199 / edges **270/271** / **workRefs 18/18** / scheduleEvent.source 1/2（covered=1 是聊天 reminder 事件，有真实 source）/ anchor 12/12。**测试对象透明清理后（副本）**：该事件设 `deleted_at` + 移除派生提醒 `ntf-v9750` → **gate PASS**；nodes 197；ownerOrphan **0**；sourceOrphan **0**；crossOwner 0；edges **269/269 = 100%**；**workRefs 18/18（required=covered，missing []）**；scheduleEvent.source **1/1**（真实聊天 reminder）；artifact.anchor **12/12**；gaps []。（`dynamic-all-summary.json`、`coverage-dynamic-all-raw.json`、`coverage-dynamic-all-clean.json`） |

**→ 3846 最终 live 结论：legacy PATCH 修复生效；正常使用（主段+14 探针+extras+UI 同款动态写）后 clean 副本 coverage 100%、orphan 0、workRefs required=covered；前一轮唯一 S1 已清零。**

## F.5 最终判定与残余（V2 口径）

- **S0 = 0**（V2 范围：鉴权/跨 owner/密钥/数据破坏未发现；越权全 PASS）。
- **S1 = 0**（最终）：3845 暴露的 1 条 legacy PATCH 更正丢 workRefs → `7e327ba3` 修复 → V2 离线 **7/7 PASS** + **3846 live 同款无 mode PATCH PASS**（fact-50734f4c / fact-57526625 workRefs 均保留），after-all clean coverage **269/269、workRefs 18/18、orphan 0、gate PASS**。旧 build 3839/3845 的 FAIL 仅作回炉前对照保留。
- **S2 / 残余（final4/final3 数据）**：
  - `realtime.tck_reflects_new_task`：新号建今日 due 任务后 `tck/today` 0 items（S2 既有；brief/batch/board/suggestions 均反映）；
  - `fact-9046 验收任务a5be3a开会` 仍 raw 保留（照护清单 sources=5 引用；记忆读口已隐藏、懂你层 0 命中；照护清单展开 sources 仍见 label）；baseline `artifacts` 出现 验收×2；`projects` 表 1 个 `验收项目1797108966`（status=archived；coverage excluded）；`tomorrow_schedule_events` 4 条旧「验收/测试」标题行（旧数据；coverage excluded）；`tck/index` 1 条旧「测试」字样历史卡（非 GA26）；`archive/export` 含归档测试数据；
  - 旧 build 3838 的 14/14 探针证据保留作对比；3839 的 11 条 402 BLOCKED 已由本轮 14/14 取代（旧记录保留在 §R7.1.5/`v2/r71/probes-3839-blocked402.json`，不再作为最终阻塞）；
  - V1 负责的 UI 首卡/28vs20/冲突提示等以 V1 报告为准；V2 本轮未复走 UI（只 API/数据/证据）。
- **证据索引（本轮）**：3845 → `v2/r71final.json`、`v2/r71final-probes.json`、`v2/r71final/**`（并复制 `v2/r71/final/**`+`final-*.json`）；**3846 最终** → `v2/r71final2.json`（31/32）、`v2/r71final2-probes.json`（14/14）、`v2/r71final2/extras.json`、`env-*`、`coverage-clean-snapshot.json`、`coverage-dynamic-all-raw.json`、`coverage-dynamic-all-clean.json`、`dynamic-all-summary.json`、`dynamic-live-3846.json`、`p0-redproofs.json`、`audit-variants.json`、`coverage-r71-final3-clean.json`、`coverage-r71-final3-dynamic-live.json`；并复制到 **`v2/r71/final2/**` + `v2/r71/final2.json` / `final2-probes.json` / `final2-*-checks.json`**。脚本 `verify-v2-redteam.mjs`、`verify-v2-r71-extras.mjs`、`verify-v2-r71-dynamic-live.mjs`（已改 UI 同款无 mode）、`verify-v2-r71-legacy-fix-offline.mjs`、`verify-v2-r71-after-all-scan.mjs`、`verify-v2-audit-variants.mjs`。
