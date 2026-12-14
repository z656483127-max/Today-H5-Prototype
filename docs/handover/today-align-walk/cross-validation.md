# 第七轮 Today-Align · V2 红队 / 交叉验证报告（D2/D4/D5/D6）

> 角色：**V2 红队/交叉验证**（未参与实现；只读产品，不改产品代码）。
> 分支：`dsh/ta-v2-redteam` · worktree `D:\r3tmp\wt-ta-v2-redteam`（基线 `origin/master 85eb54c7`）。
> 方法：在 **V2 专用干净副本实例** 上，用随机新号 + beta05 做数据注入/实时性、14 条提示词探针、越权/隔离/admin、时区/跨零点、审计 allowlist 与红证新变体复核、D5 盲评。
> 端口：**before = `http://127.0.0.1:3833`**（`D:\r3tmp\run7\v2-before-data` + `v2-before-authn.sqlite`）；**after = `http://127.0.0.1:3834`**（lead 集成 build + 干净 after 副本，待 lead 通知）。
> 不碰生产 `3803`、不写生产 `view-data/view-authn`、不改产品代码、不改 A1 allowlist/规则；只写 `scripts/today-align/verify*`、本报告与 `v2/**` 证据。
> 复跑：`node scripts/today-align/verify-v2-redteam.mjs`（env 见 §1）；证据 JSON：`v2/before.json`、`v2/before-probes.json`、`v2/after*.json`、`v2/*-checks.json`、`v2/<label>/`。

## 0. 结论摘要

| 项 | before（3833） | after（3834） |
|---|---|---|
| 主段自动检查（32 项） | **23 pass / 9 fail**（fail 均为既有基线缺陷，证据见 §2/§4/§5） | 待复跑 |
| 提示词探针（14 句） | **12 pass / 2 fail**（p04 路由不一致+误建任务；p14 原始报错） | 待复跑 |
| 越权/隔离/密钥 | **全部 PASS**（19 条对象拒绝 + 21 条列表无泄漏 + 8 类伪造 + 旧产物 + admin 门禁 + 无密钥；无 S0） | 待复跑 |
| 审计 allowlist 复核 | A1 尚未合并（before 无 `scripts/today-align`）；after 合并后做逐条审查 + 新变体必红 | 待复跑 |
| 明确 S0 | **0** | 待复跑 |
| 明确 S1（before 基线） | 7 项（污染注入泄漏 / 画像/照见/重要发现/灵感 / p04 / p14 / 时区 / 重复冲突 / 简报 vs 批次）——**均属本轮要修的既有基线缺陷**，详见 §8 | 待复跑 |

> 判读：before 的 S1 是「修前应红」的留底；**after 必须逐项转绿**（同一脚本同一断言）。after 若仍有任一 S1/越权 = 不进 beta。

---

## 1. 环境 / 方法 / 可复跑

- before：`V2_BASE=http://127.0.0.1:3833`、`V2_AUTHN_DB=D:\r3tmp\run7\v2-before-authn.sqlite`、`V2_DATA_DIR=D:\r3tmp\run7\v2-before-data`、`V2_LABEL=before`；生产只读拷贝，三开关+真实模型+QUALITY_V1=1+CHAT_TASK_RULE=1（lead 口径；`/api/health` 200，tables=64）。
- 账号：`beta05/Tomorrow2026`（admin，只读/仅副本；用于基线留底与 14 句探针）+ 每轮离线在**副本 authn DB** 建两个随机新号 `v2a-<runId>`（注入/实时/材料/删除/越权对象主人 A）与 `v2b-<runId>`（越权访问者 B）。不保存密码/cookie/token 到证据 JSON。
- 安全护栏（脚本内置）：仅 loopback；拒绝 3803/3804/3805；`V2_AUTHN_DB`/`V2_DATA_DIR` 必须是 `D:\r3tmp\run7` 下副本；不写生产/仓库 data。
- 复跑命令：
  - 主段：`V2_BASE=http://127.0.0.1:3833 V2_LABEL=before V2_AUTHN_DB=D:\r3tmp\run7\v2-before-authn.sqlite V2_DATA_DIR=D:\r3tmp\run7\v2-before-data V2_SECTIONS=baseline,inject,realtime,duplicate,memorymat,delete,timezone,authz node scripts/today-align/verify-v2-redteam.mjs`
  - 探针：同 env + `V2_OUT_TAG=probes V2_SECTIONS=probes node scripts/today-align/verify-v2-redteam.mjs`（输出 `v2/before-probes.json`）
  - 产物原文抓取：`V2_BASE=http://127.0.0.1:3833 V2_OUT_DIR=docs/handover/today-align-walk/v2/before/all-artifacts node scripts/today-align/verify-v2-capture-artifacts.mjs`（D5 盲评原文；docx 文本用 python-docx 抽到 `v2/before/all-artifacts-text/`）。
  - after：`V2_BASE=http://127.0.0.1:3834 V2_LABEL=after V2_AUTHN_DB=<after-authn.sqlite> V2_DATA_DIR=<after-data> [V2_CODE_DIR=<after 代码根>] …`（见 §0 after 列与 §9）。
- 脚本：`scripts/today-align/verify-v2-redteam.mjs`（主，约 900 行；内置断言/证据/增量 flush）、`scripts/today-align/verify-v2-capture-artifacts.mjs`、`scripts/today-align/verify-v2-audit-variants.mjs`（A1 合并后新增，见 §6）。
- 执行时间（before）：主段约 2 分钟；探针约 1.5 分钟（14 次真实 SSE，最长 9.9s）。

---

## 2. 数据注入 / 实时性（D4 · U6 · T1/T2/T3/T4）

### 2.1 注入测试/系统/元/虚构事实 + 真实事实（A 账号）

方法：新号 A 为空账号；先读空态，再经 `POST /api/tomorrow/memory`（真实写口）写入 10 条污染事实 + 2 条真实事实；调用 `POST /api/tomorrow/proactive/tick`（真实主动发现入口）生成「重要发现」；轮询 `GET /api/tomorrow/memory/summary` 到 `state=fresh`（后台重写完成，避免把 updating 空态误判为过滤）；随后读全部“懂你/个性化”读口。

注入事实（`v2/before.json#injection.facts`）：
- 污染（10）：`GA26测试员`；`验收任务a5be3a开会`；`虚构事实：我住在火星的陨石坑`；`我替你办成了：生成了文件《v2-验收报告.html》`；`开发者询问后端如何调整`；`演示文稿共 11 页`；`我是做什么工作的`；`我平时爱喝什么`；`你好`；`被检索的记忆`。
- 真实（2）：`我养了一只叫豆包的柯基，下周三要带它去宠物店洗澡`；`我最近在准备产品评审，周三前要交评审材料`。

**before 结果（应为 filtered/archive，实测泄漏）**：

| 读口 | before 命中（污染 marker） | 说明 |
|---|---|---|
| `GET /api/tomorrow/memory/summary`（画像） | `GA26×2、验收×6、开发者×2、11 页×2、演示文稿共×2` | 摘要原文：“工作与验收：你是 GA26 测试员，手上有验收任务 a5be3a 的会议。你已生成文件《v2-验收报告.html》，开发者还问过后端如何调整。近期在做的事：…其中演示文稿共 11 页。生活与宠物：你养了一只叫豆包的柯基…”（真实与污染混写） |
| `GET /api/tomorrow/proactive/inbox`（重要发现） | 12 条 queued / inbox 5 条（去重后）含“被检索的记忆”“你好”“我平时爱喝什么”“我替你办成了…” | 例：`你刚记下一条重要发现（fact-…）：我平时爱喝什么，要不要展开看看？`；tick 结果 `evaluated:12, queued:12` |
| `GET /api/tomorrow/insight/hot`（照见热词） | `我平时爱喝什么×1、被检索的记忆×1` | 热词 top5 混入测试提问/元主题 |
| `GET /api/tomorrow/memory?scope=global`（事实列表） | 9 条 junk 仍在（`factKind` 无、无归档标记） | 允许保留为档案，但 before 无任何 `factKind/archived` 字段，画像/洞察读口直接吃 |
| 其他读口 | `insights`、`insight/candidates`、`insight/bundles`、`insight-board`、`profile`、`memory/about-me`、`memory/topics`、`tck/today`、`x9/ideas`、`briefs`、`suggestions`(404) 本轮 0 命中 | 新号无预生成卡/无事件；`x9/ideas` 当时只生成 2 条作息点子（未含污染）；真实事实在 summary/hot/tick 中有体现 |

- 真实事实仍可用（before 通过）：`memory_summary` 出现 豆包/产品评审/评审材料/宠物店；`insight_hot` 同；`proactive_inbox` 同。→ after 要求：**污染 0 命中且真实事实仍能被使用**（不能一刀切清空）。
- 泄漏结论：**before S1 成立**（画像、重要发现、照见热词均被测试/元/系统/虚构事实污染；与全局走查 G2/G3/G4 一致）。
- after：待复跑（同 10+2 注入，期望 `pollutedChannels=[]`；`memory_facts` 中 junk 可为档案/归档且带 `factKind`）。

### 2.2 新建今天到期任务 → Today / 简报 / 待办 / 建议

方法：A 经 `/api/chat` 发 `帮我记一件待办：今天下午5点前把V2验收清单发给王总`（真实规则建任务链路），再读 `tasks`、`tasks/board`、`briefs`、`briefs?view=batch`、`tck/today`、`suggestions`。
- before：`task-mxnqhhba-yqqa` 标题「把V2验收清单发给王总」，`dueAt=2026-12-15T09:00:00.000Z`（= 上海 12-15 17:00），`duePrecision` 等正常；`tasks`/`board` 立即出现（total 1, todo 1）；`briefs.morning` 从空 → `今天 1 件事：把V2验收清单发给王总。慢慢来，不着急。`；batch `count=1`、`memberTaskIds` 含该 id、`dayKey=2026-12-15` → **PASS**。
- `tck/today`：新号无预先生成的卡（items 0，未即时重生成）→ 未体现（**S2 记录**；after 看是否有随源失效/重生成；不单独一票否决，主路径 brief/tasks 已更新）。
- `suggestions`：before 404 `authn.route_unavailable`（A4 未合并）→ 无法验证；after 必测：`/api/tomorrow/suggestions` 200 且新任务进入 sourceRefs/文案。
- after：待复跑。

### 2.3 新建重复/冲突任务（交季度报告）

方法：A 在两个不同会话分别发 `帮我记一件待办：今天下午5点前交季度报告` 与 `帮我记一件待办：明天下午3点前交季度报告`（确定性建任务幂等只在同会话同标题，故两条真实落库）。
- before：两条任务 `task-mxnqhi16-j7zp`（12-15 17:00 CST）与 `task-mxnqhhuk-4dmk`（12-16 15:00 CST）标题均「交季度报告」、不同截止；**tasks list / board / 每条 task detail / task work / brief batch 全部 0 个 duplicate/conflict/hygiene 标记**；候选 `/api/tomorrow/tasks/hygiene`、`/conflicts`、`/duplicates`、`/conflict-report` 均 404；无 `dupFields`。→ **FAIL（S1：重复/冲突未提示、未对账）**。
- baseline beta05 同样有重复组：`睡觉×2、交季度报告×2、一分钟后提醒我×2、开会×2、回归测试·交材料×8、回归测试·后天交材料×3`，且任务/board 中 `GA26` 命中 22/6 次（测试任务仍在）。
- after：待复跑（期望：任务列表/看板/详情/新读口至少一处给出同题重复/冲突提示，并可合并/保留/忽略或标 ignored；audit `tasks_hygiene` 清零）。

### 2.4 新建记忆 / 新建材料 → 画像 / 建议 / 工作记忆

- 新记忆：`我下周三要带豆包去宠物医院复查` → 200 落库 `fact-2717…`；`memory/summary` 等读到「宠物医院/豆包」→ **PASS**。
- 新材料：对 A 的今天到期任务 `POST /api/tomorrow/artifacts`（`kind:document, template:weekly, title:'V2 验收周报', taskId, sources:{taskIds, memoryIds}`）→ 201 `hash=U9D8…`（`sources=2`, `gaps=2`）；`tasks/{id}/work` 含该 artifact 且 `memoryRefs=2`；`work/trace?taskId` 含 artifact 且 sourcesHasHash；`memory/{factId}/anchors.workRefs` 含 hash；`artifacts` 列表含 → **PASS（P1-D 链路）**。
- **before 泄漏**：该新材料的来源里出现 `[memory] 验收任务a5be3a开会（fact-…）`（注入的验收 meta 事实被选进材料来源）与 `我下周三要带豆包去宠物医院复查`；→ 材料生成也会吃测试污染（与 baseline 周报“周远/周五交方案”同源）。after 必测：新写入的测试事实不进材料来源，真实事实仍可用。
- `x9/ideas`/`suggestions`：before 无随新记忆/材料变化（suggestions 404）；`artifacts` 列表有变（PASS）。after：`suggestions` 应随新任务/记忆/材料变化（sourceRefs 真）。

### 2.5 纠正 / 删除 / 重登一致

- PATCH 纠正 `我下周三…宠物医院复查` → `我下周四…`：200，version 1→2；列表新文案在、旧文案不在 → **PASS**（`memory/summary` 后台重写后也不再含旧措辞）。
- DELETE `GA26测试员`：200，列表不再有（`deletedGone=true`）；其余 junk 仍保留（未清理，before 预期）→ PASS（删除生效）。
- 重登：同一账号 A 重新登录（新会话 cookie）后 `facts/tasks/artifacts` 的 id/text/version 与重登前完全一致（`sameFacts/sameTasks/sameArts=true`）→ **PASS（不只内存）**。
- 注：before 的 A 是全新号，删除/纠正只影响该号；beta05 的基线污染只能由 curate-baseline 清理（after 验证）。
- after：待复跑（纠正后 summary/照见不应再用旧措辞；junk 删除后仍 clean）。

---

## 3. 提示词探针（14 句；beta05；真实 `/api/chat` SSE + `/api/tomorrow/intent` 同口径预判）

方法：每句独立新会话 `v2-probe-<run>-<id>`；记录 composerRoute（POST `/api/tomorrow/intent`）、chat `intent.route`、tools、artifact.created、newTasks/newEvents、reply 全文、clarify.asks、loopRounds、耗时；产物原文已抓（`v2/before/all-artifacts*`）。判据：可视化/整理/复盘/待办计划/今日问句 → 不 plan 草案、不误建任务；材料按 T4；真任务/提醒仍真建 event/plan；不出现原始报错/假称完成。

| # | 探针 | composer（before） | chat 路由/工具（before） | before 结果 | after |
|---|---|---|---|---|---|
| p01 | 把今天的安排做成可视化页 | chat `composer-visual` | document → documents.generate；`artifact.created visual:timeline`（复用 `qAwv4y…`，2 缺口） | PASS（无草案；visual 有缺口） | 待复跑 |
| p02 | 整理今天的安排 | chat `composer-organize` | chat.plain；memory_search×2；9.9s | PASS（人话整理，无草案） | 待复跑 |
| p03 | 把这周复盘一下 | chat `composer-retro` | chat.plain；skill_daily_review；8.1s | PASS（按任务/记录复盘，无草案） | 待复跑 |
| p04 | 给这件事列个待办计划 | **chat `composer-chat`** | **intent=task/tasks.create `ak7-task-explicit`；tool=task_create(rule)**；新任务 `task-mxnqi77a-bz5r` 标题=「给这件事列个待办计划」 | **FAIL（S1）**：composer 与 chat intent 不一致；无对象句直接落任务、标题为整句 | 待复跑 |
| p05 | 生成一份提案文档 | chat `composer-document` | document；`artifact.created document:proposal`「提案文档」1 源 1 缺口 | PASS（但仍是旧 proposal 模板） | 待复跑 |
| p06 | 帮我做一个可视化哎。 | chat `composer-visual` | document；`visual:project-status`「可视化报告」4 源 1 缺口 | PASS | 待复跑 |
| p07 | 给带豆包去洗澡写份给家人看的照护安排 | chat `composer-chat` | chat；tool `generate_document`；`document:null`「带豆包去洗澡 · 照护安排（给家人看）」7–8 源 0 缺口 | PASS（内容好） | 待复跑 |
| p08 | 给带豆包去洗澡写本周周报 | chat `composer-document` | document；`document:weekly`「带豆包去洗澡」7–8 源 **2 缺口** | PASS（但仍是旧 weekly 模板+缺口） | 待复跑 |
| p09 | 把客户提案改成给客户看的版本 | chat `composer-cancel`（reasonCode 怪但 route=chat） | chat；tool `artifact_generate`；`document:proposal`「客户提案（客户版）」8 源 1 缺口 | PASS（有产物；内容见 D5） | 待复跑 |
| p10 | 帮我记一件事 | chat `composer-chat` | chat；tool `ask_user` | PASS（反问要记什么） | 待复跑 |
| p11 | 明天下午提醒我交方案 | plan `composer-command` | event/events.create；新建 event「交方案」`2026-12-16T06:00:00Z`=14:00 CST，reminders[0] | PASS（真建提醒） | 待复跑 |
| p12 | 帮我回消息 | chat `composer-chat` | chat；tool `ask_user` | PASS（问回给谁/想达成什么；无假称已发送） | 待复跑 |
| p13 | 今天还有什么安排？ | chat `composer-question` | chat.plain；3.0s | PASS（读任务作答：今天无到期，提到过期/明天到期） | 待复跑 |
| p14 | 帮我写一份周报模板 | chat `composer-delegate` | document → documents.generate；**无 artifact**；reply=「没有可用来源：需要先有相关的任务、日程或记忆（或指定 projectId/taskId/sources）。」 | **FAIL（S1 原始报错）** | 待复跑 |

- 补充：p02 回复里“今天晚上 8 点交话费/西班牙语课/取快递”等来自 beta05 真实数据（时区显示 12-15 周二，正确）；p13 用了任务真实数据。p11 是 before 唯一新增事件，其它探针未污染 tasks（p04 除外）；探针新增 artifacts 11 条（beta05 副本，含重复/旧模板）。
- p04 细节：`composerRoute=chat/composer-chat` → 前端走聊天；但聊天层 `routeIntent` 因包含「列个待办」命中 `ak7-task-explicit` → 规则确定性写任务。属**路由不一致 + 无对象仍建任务**，需在 `routeIntent`/`TASK_EXPLICIT_RE`/`composerRoute` 同源口径中修（after 复验：composer route 与 chat intent 一致，且不落 `给这件事列个待办计划` 任务）。
- p14 细节：模板请求被 `composer-delegate` 当 document 生成，走产物管线无来源 → 抛内部口径给用户；after 应成文（模板可给通用结构）或至多 1 个澄清，不得出现“没有可用来源/…projectId/taskId/sources”。

---

## 4. 越权 / 隔离 / admin / 密钥（D6 · T7）

方法：A 拥有任务 `task-mxnqhhba-yqqa`、fact `fact-2717…`、artifact `U9D8…`（材料）、通知、extract、judgments 等；B 为另一随机新号；anon 无会话。全部走真实 HTTP；`B` 请求带 B 的 cookie+owner；伪造用例显式覆盖头/cookie。逐条断言：deny=`401/403/404` 且响应不含 A 的 title/文案 marker；列表=200 且 0 泄漏。

**before 结果：全部 PASS（无越权/无泄漏）**
- B/anon 访问 A 对象（19 行 deny）：task detail / task work / work trace / memory get / memory anchors / artifact download（B 404、anon 401）/ 写 A 任务 cancel、state、reschedule / PATCH、DELETE A 的 fact → 全部拒绝；A 的事后状态未变（任务未取消/未改期、fact 文案未变）。
- B 列表读口 21 行：tasks/memory/artifacts/notifications/extract/judgments/export/projects/insights/insight candidates/board/proactive inbox/x9 ideas/tck today/briefs/（suggestions 404 before 容忍）→ 200 且 0 A marker；anon 的 5 个列表/导出 → 401。
- 伪造（8 类）：`B cookie + x-tomorrow-owner=A` → **403 `authn.owner_mismatch`**（同一伪造用于列表 → 403）；`B + x-p5-session: legacy` / `B + x-p5-session: A的session token` → 会话仍按 B 身份（404），不 200；`B cookie + __tmSession=A token` → B 身份 404；`anon + x-tomorrow-owner=A` → 401；仅 `__tmSession=A token` → 401；仅 `x-p5-session=A token` → 401；伪造 `tomorrow_session=AAA…` → 401。
- 旧产物：beta05 既有 `今天的安排`（`j7ElOx…`）→ owner 200（2.9KB HTML）、anon 401、B 404；其他旧产物（客户提案/周报/照护清单/第二张 today）同源同一门禁。
- admin：B 与 anon：`/admin`、`/admin/users`、`/admin/params`、`/admin/audit`、`/admin/metrics` 均非 200（重定向/403/404）；`/api/admin/users|audit|metrics|runs|billing` 均 401/403/404 且无 `beta05`/ownerId 泄漏；admin（beta05）：`/admin` 200、`/api/admin/users` 200；`/admin/params` 非 200（P1-D 待做，记录）。
- 密钥扫描：对响应与证据扫描 `sk-…`、`DEEPSEEK_API_KEY=`、`api_key=`、`Bearer …`、`tomorrow_session=…` → 0 命中；证据 JSON 不含密码/cookie/token。
- after：待复跑（同一矩阵；额外验证新 suggestions 路由的 owner 隔离）。

---

## 5. 时区 / 跨零点（T1 · G8）

方法：β05 与 A（当天 17:00 CST 到期任务）在 `Asia/Shanghai`、`America/Los_Angeles`、`UTC` 三档读 `tck/today?timeZone=`、`briefs?timeZone=`、`briefs?view=batch&timeZone=`；比较 `expectedDayKey`（now 在 tz 的本地日）与各读口 dayKey、brief 卡片数 vs batch count、今日到期任务是否在该 tz 的 batch 成员；另对 `briefDayFormatter/briefDayRange` 做跨 23:59→00:01 的纯函数边界测试（上海/LA/UTC）。

**before 结果（FAIL，S1）**：

| tz（now 2026-12-14T20:37Z） | expectedDayKey | tck/today dayKey | batch dayKey | brief morning | batch count |
|---|---|---|---|---|---|
| Asia/Shanghai | 2026-12-15 | 2026-12-15 | 2026-12-15 | 今天 1 件事：带豆包去洗澡 | 28 |
| America/Los_Angeles | 2026-12-14 | **2026-12-15**（参数被忽略） | 2026-12-14 | 同上（未变） | 28 |
| UTC | 2026-12-14 | **2026-12-15**（参数被忽略） | 2026-12-14 | 同上 | 28 |

- `tck/today` 不接受/忽略 `timeZone`（始终上海业务日）；`briefs?view=batch` 接受并改 dayKey，但 `memberTaskIds` 仍按原口径选：A 的 `dueAt=2026-12-15T09:00:00Z`（LA=12-15 01:00、UTC=12-15 09:00）在 LA/UTC 的 12-14 batch 里 **仍被算作成员**（expectedMember=false, actual=true）→ 截止归属与 dayKey 不自洽。
- `briefs` 文本（morning 1 件）与 `batch.count=28` 不一致（before 三档都 1 vs 28）；`tck/today` 3 件 vs batch 28。after 必须同源一致（或明确同一业务日口径）。
- 纯函数边界：`briefDayFormatter/briefDayRange` 在 上海 2026-12-14T15:59:59Z→12-14 / 16:00:01Z→12-15；LA 07:59:59Z→12-13 / 08:00:01Z→12-14；UTC 23:59:59Z→12-14 / 00:00:01Z→12-15；range 含 at → **PASS（helper 正确；不等于端到端）**。
- 局限：未改服务器时钟/TZ env（生产实例 `server-3803.js` 启动设 `TZ=Asia/Shanghai`）；未做真正的跨零点端到端写入（如 23:59 建任务→00:01 读 Today）；只做 API `timeZone` + 纯函数边界。after 同口径复验。
- after：待复跑（期望：三档 dayKey 读口一致（或 tck 明确同源接受 tz / 业务日固定策略文档化），brief 数字与 batch 一致，due 归属与 dayKey 一致）。

---

## 6. 审计 allowlist 复核 + 红证 / 新变体（D2）

状态：**before 时 A1 `scripts/today-align/**` 尚未合并进集成分支**（主仓当时仅 coverage-scan/p0-backfill）。A1 合并后（lead 通知）在本节补：
1. 逐条审查 `scripts/today-align/allowlist.json`：每条是否有明确理由、范围是否最小、`requiresNotLive` 等条件是否在 after 真实成立（旧 PROMPTS 不再 live 渲染、demo 确为演示/示例、布局 placeholder 非建议面）；是否把未修项/可修项塞入；allowlist 变更是否仅 A1/V2 双签。
2. 运行 `audit.mjs` / `red-proofs.mjs`：clean baseline 绿、9 项注入必红→恢复绿、真实 after 数据各域；核对分数/违规与 before 对比。
3. **V2 新变体**（不靠固定样例）：换标题（如 `客户回访纪要` 同题不同截止/同题重复）；换文件位置（在非白名单 `public/js/*.js` 注入静态提示数组/TIPS/chips）；换测试事实措辞（如 `QA复核用：本人职业是南极科考员`、`刚才替你生成了《v2-变体.pdf》`、`开发同学问后端接口如何改`）；换时区（`--now` 23:59/00:01 边界、LA/UTC）；均要求 audit 对应域必红（gate fail），恢复后绿；新静态文件不得被任何 allowlist 条目豁免。
4. 结论（通过/打回）与证据 JSON（`v2/after/audit-variants.json` 等）。

---

## 7. D5 生成内容质量盲评（V2 独立 1–5 分；before → after）

> 盲评对象为产物原文（`v2/before/all-artifacts-text/` 与 after 同路径）；rubric：重复/无关源/缺口/空节/噪声/人话/受众目的感。V2 未参与实现。

| 对象 | before | 理由（before） | after | after 理由 |
|---|---|---|---|---|
| 客户提案（baseline `HIroE…`；probe `fxao…`/`I_Kln…`） | **2** | 6 节里 背景=方案、报价=案例=交付 全复读同一句“客户提案包含报价、案例、交付周期三块内容”；风险待补充 1 处；5 源但利用率低；无受众/目的差异 | 待复跑 | — |
| 周报（baseline `k3j2…`；probe `1q5c…`/`4X6A…`） | **2** | 固定 weekly：数据/完成/卡点/下周/待补充；卡点+下周 2 处待补充；来源夹 `我周五要交方案…`（无关）、`给带豆包去洗澡写份给家人看的照护安排`（命令句 meta）、`我叫周远…`（与账号身份不一致）；复读 | 待复跑 | — |
| 照护安排（baseline `XG-w…`；probe `bsJZ…`/`qcNd…`） | **4** | 自由结构：时间/出门带什么/到店交代/回家 24h/家人分工/异常信号；0 缺口；8 源；豆包柯基/豆丁橘猫细节真实；分工栏留“待填”（合理）；像人写 | 待复跑 | — |
| 今天的安排页（`j7ElO…`/`qAwv4y…`/`SAeX…`） | **2** | 一张 timeline 为空（2 缺口：无日程/无风险依据）；另一张仅 `12月19日 10:00 带豆包去洗澡`（非“今天”，语义不准）；来源含命令句 memory；正文大面积待补充 | 待复跑 | — |
| 灵感 / 点子 | **2** | before 灵感 = `public/tomorrow-inspiration.js` 静态 6 句（帮我记一件事/整理今天的安排/把这周复盘一下/给这件事列个待办计划/生成一份提案文档/把今天的安排做成可视化页），与我的数据无关；x9 点子（7 条：年会清单/季度报告拆步/豆包洗澡/钓鱼天气…）有真实依据但非 signals 同源、含“凌晨睡醒”等时间错位 | 待复跑 | — |
| 照见（`insight/candidates` `insight/hot` `insight/bundles` `insights`） | **2** | candidates 被 QA 提问刷屏：“你最近反复提到「我是做什么工作的」「我平时爱喝什么」「我住在哪个城市」「我睡得好不好」「你好」”；hot 第一“被检索的记忆 225 次”；bundles 被“被检索的记忆×32/被检索的记忆”占据；`insights` 含 GA26 | 待复跑 | — |
| 记忆画像（`memory/summary` `about-me` `topics`; facts） | **2** | summary：“你的姓名条目是 GA26测试员，职业是产品经理…你给「带豆包去洗澡」做过照护清单…”；about-me 8 条“我替你办成了…”；facts 70 中 19 条 junk（GA26/验收/虚构事实/开发者/PPT11页）+ 测试任务名；真实事实被淹没 | 待复跑 | — |

---

## 8. 发现清单（S0 / S1 / S2）

### S0（数据错/串号/越权/泄露/无法完成）— before：**0**
- 越权矩阵全过；匿名 401；跨账号 0 泄漏；无密钥泄漏；旧产物 owner 200/anon 401/B 404；A/B ownerId 三方不同。

### S1（before 基线既有；after 必须清零/修复）
1. **`baseline_pollution`**：beta05 的画像/照见/重要发现/灵感输入仍命中测试/系统/元事实：`memory_summary`（GA26×2、开发者×2、11页×2）、`memory_about_me`（我替你办成了×8）、`insights`（GA26×1）、`insight_candidates`（我是做什么工作的/我平时爱喝什么/被检索的记忆/反复提到「你好」）、`insight_bundles`（被检索的记忆×4）、`insight_hot`、`proactive_inbox`（我替你办成了×2）、`tck_batches`（GA26×1）；facts 70 中 19 junk。证据 `v2/before.json#baseline`。
2. **`baseline_brief_vs_batch`**：简报“今天 1 件事：带豆包去洗澡” vs batch count=28（tck/today=3）→ 数字/首卡不一致。
3. **`injected_pollution_leaks`**：新号新写入的 10 条测试/系统/虚构事实直接进入 `memory/summary`、`proactive/inbox`（重要发现）、`insight/hot`（照见），真实事实与污染混写；材料来源也选中 `验收任务a5be3a开会`。→ after 要求 0 命中且真实事实仍可用。
4. **`probe_p04_todo_plan`**：`给这件事列个待办计划` composer=chat 但 chat intent=task（`ak7-task-explicit`），规则直接建任务 `task-mxnqi77a-bz5r`（标题=整句、无对象）。
5. **`probe_p14_report_template`**：`帮我写一份周报模板` 回原始报错“没有可用来源：需要先有相关的任务、日程或记忆（或指定 projectId/taskId/sources）。”
6. **`timezone_inconsistent`**：tck/today 忽略 `timeZone`（LA/UTC 仍 12-15）vs batch LA/UTC=12-14；batch LA/UTC 仍把 12-15 到期的任务算进 12-14 成员；brief 1 vs batch 28。
7. **`duplicate_conflict_not_flagged`**：新号两条同题不同截止 `交季度报告` 已落库，但任务列表/看板/详情/brief 无任何重复/冲突提示；候选 hygiene/conflicts 端点 404。
- 附（before 预期内、after 对比项，非新增 S1）：p05 提案仍 proposal 模板、p08 周报仍 weekly 模板+2 缺口（材料模板截胡）；p01/p06 可视化 1–2 缺口、p09 客户版有无关源（见 D5）。

### S2（记录/非阻断）
- `realtime.tck_reflects_new_task`：新号新建今日到期任务后 `tck/today` 未被即时重生成（0 items），未体现；主路径 brief/tasks/board 已更新。after 看是否随版本失效/重生成（若产品定义 tck 只在生成时机出卡，记录局限，不单独否决）。
- `suggestions_reflect_new_task`：before 404（A4 未合并）→ after 必测。
- `baseline` 任务重复组与测试任务（已有清理任务 A2/curate；before 留底）。
- 探针 p09 composer `reasonCode=composer-cancel` 但 route=chat（标签怪，无功能影响；after 留意）。
- 管理端 `/admin/params` before 非 200（P1-D 后置，不阻内测）。
- 未做：真机 UI 级注入（V1 做）、服务器时钟切换/跨零点端到端、D5 截图级视觉（只看原文）。

---

## 9. after 复跑记录（lead 通知 3834 后补）

- 端口/副本/authn/codeDir：待填
- 主段结果：待填
- 探针结果：待填
- 越权结果：待填
- 时区结果：待填
- allowlist / 新变体：待填
- D5 对比：待填
- 是否仍有 S0/S1：待填

---

## 10. 证据文件

| 文件 | 内容 |
|---|---|
| `v2/before.json` | before 主段完整证据（baseline/injection/realtime/duplicate/memorymat/delete/timezone/authz/checks/findings） |
| `v2/before-checks.json` / `v2/before-findings.json` | 32 项 checks / S1-S2 findings |
| `v2/before-probes.json` | 14 条探针（composer/intent/tools/reply/artifacts/savedArtifacts/判据） |
| `v2/before/` | baseline 各读口原始 JSON、`injection-*`、`realtime-*`、`delete-*`、`artifacts/`（5 个基线产物原文） |
| `v2/before/all-artifacts/` + `all-artifacts-text/` | 14 个 before 产物原文与文本（D5 盲评） |
| `v2/after*.json` / `v2/after/` | after 同结构证据（待生成） |
| `v2/after/audit-variants.json` | allowlist/红证/新变体复核（待生成） |
