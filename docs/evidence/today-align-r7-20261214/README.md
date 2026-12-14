# 第七轮 · Today-Align 自动化对齐 + 多 Agent 并行 + 交叉验证 + 用户走查 · 收口证据

> 依据：`C:\todaycap\handover\创造模式总控-自动化对齐Today标准-总包-20261214.md` + `创造模式-多Agent并行与交叉验证-用户走查-编排卡-20261214.md`（Wave0→4、A1–A5 + V1/V2、7 维交叉验证、S0/S1 一票否决）。
> 分支：`dsh/today-align-r7-20261214`（基于 `origin/master 85eb54c7`；已合 8 个分身分支；未 push master、未部署 3803、未写生产 `view-data`/`view-authn`、未动演示链、未改 `public` 设计系统/CSS 规则）。集成分支已 push 到 origin；lead 合并/部署/生产 apply 由 lead 做。
> ownership：[docs/plan/agent-ownership.md](../../plan/agent-ownership.md)（实际角色/写范围/批准补充/分支）。
> **最终结论（诚实）**：**Today-Align Gate 仍未达（fail）**，不能按全绿收口；S0=0（无越权/串号/无法完成主旅程），但 V1 user walk after 仍有 **S1 残留**（13 项，after2 修掉/复核了 brief+hero 同源、照见 hot/bundles 污染、artifacts 列表 origin 等；仍余若干 S1/S2）；A1 audit after 快照 score 9→61、6/10 域绿、21 条残余（旧产物/任务未处置/facts 2）；P0 coverage Gate fail。详见 §3–§5 与 `a1/after/README.md`、`docs/handover/today-align-walk/user-walk-report.md`、`cross-validation.md`。

## 0. 交付索引
| 路径 | 内容 |
|---|---|
| `scripts/today-align/signals.mjs` | A1 只读共享 signals（Asia/Shanghai 业务日、owner 隔离、版本指纹、过滤系统/测试事实） |
| `scripts/today-align/audit.mjs` + `lib/**` + `allowlist.json` | A1 审计 CLI：9 内容域 + cross_reads；T1–T8；allowlist 仅 3 条（旧 PROMPTS 路由回归 requiresNotLive / OB_DEMO 演示 / 表单布局示例）；`--data/--base/--json/--md/--strict/--trend`；退出 0/1/2 |
| `scripts/today-align/red-proofs.mjs` | A1 9 项旧 bug 注入必红→恢复绿（R1 模板截胡…R9b 空/悬空 refs；冻结旧实现，不依赖工作树是否已修） |
| `scripts/today-align/run-today-align.ps1` | 一条命令 audit→red-proofs→自测→(如有)coverage-scan→可选 p5；拒绝生产路径；≤~20s（不含 p5） |
| `scripts/today-align/coverage-scan.mjs`、`p0-backfill.mjs` | P0 全来源覆盖扫描（只读）+ 可核实回填 dry-run/副本 apply/可恢复 |
| `scripts/today-align/curate-baseline.mjs` + `curate-baseline.test.mjs` | A2 基线清理：分类→dry-run→备份→apply→重建派生→undo/restore；只允许副本/显式 `--allow-production`（未用于生产） |
| `scripts/today-align/e2e/user-walk.cjs`、`artifact-digest.cjs`、`extract-artifacts.py` | V1 独立用户走查脚本（登录页→U1–U7/probes/responsive/artifact 正文） |
| `scripts/today-align/verify-v2-*.mjs` | V2 红队脚本（注入/探针/越权/时区/审计变体） |
| `docs/plan/今天对齐标准-v1.md` | Today-Align v1：T1–T8、10 域规则/阈值/allowlist/变更流程 |
| `docs/plan/活材料生成-设计说明.md`、`动态灵感与活内容-设计说明.md` | A3/A4 设计说明（含未做清单） |
| `a1/before.json`（原始快照 100/p0 84）与 `a1/after/before-corrected.json`（96/p0 80，trace 假阳性修正） | A1 before/after；`a1/after/after.json`（20:56Z 快照，score 61/21 违规） |
| `a1/after/README.md`、`a1/after/red-proofs.json`、`a1/after/coverage-scan.json` | after 逐条残余/回炉建议、红证、P0 coverage |
| `a2/` | factKind/curate：dry-run/apply/undo/restore、计数、分类样本 |
| `a3/` | 活材料探针（hijack 0/10、默认材料 10/10、tidy 恒等、before→after 0/0/3） |
| `a4/` | suggestions API proof、路由/refs/版本/空账号、static-scan-after（0 违规/6 豁免） |
| `a5/` | brief/task quality/feed/source/insights 证据与 TAP |
| `p0/` | coverage before/after、backfill dry-run/apply、overview 测试 |
| `docs/handover/today-align-walk/user-walk-report.md` + `evidence/` + `shots/{before,after,after2}/**` | V1 before/after/after2 独立走查（U1–U7、14 探针、材料正文、6 项体感分、S0/S1/S2；after 78 张+after2 截图） |
| `docs/handover/today-align-walk/cross-validation.md` + `v2/**` | V2 红队（before/after/after2、注入、探针、越权、时区、allowlist/红证/8 变体） |
| `docs/handover/today-align-walk/cross-validation-matrix.md` | 7 维交叉验证矩阵（lead 汇总） |
| `docs/evidence/today-align-r7-20261214/p5-tail.txt` | 最终 p5（见 §7） |

## 1. 角色/分支（实际执行）
| 角色 | 分支 | 关键 commit / 结果 |
|---|---|---|
| Lead | `dsh/today-align-r7-20261214` | ownership/集成/登记/p5/S1 回炉（`c4323506`）；合并 8 分支 |
| A1 审计/红证 | `dsh/ta-a1-audit` | `cdd73c20` + `f45a09c3`（trace 假阳性修正）；audit 9+1 域、red-proofs 9/9、before/after |
| A2 分型/清理 | `dsh/ta-a2-data` | `4f0aa4fa`：factKind + eligibleUserFacts + autoCommit 过滤 + curate-baseline；facts 152→95、tasks 129→63、artifacts 7→3（副本 apply，可 undo/restore） |
| A3 活材料 | `dsh/ta-a3-materials` | `4e6c8c2c` + `0ddbe0a7`：去关键词模板截胡→模型+真实来源；material brief/后处理/版本；任务面板生成合适材料/推荐/更多形态；V2 两 S1 修复 |
| A4 动态灵感 | `dsh/ta-a4-suggestions` | `e7f35bac` + `719ee8f4` + `c5f01497` + `38d8e748`：suggestions API/服务 + S1/S2/S3/S5/S6/S7 动态化；static 27→0（6 旧 PROMPTS 明示 allowlist） |
| A5 质量/简报/任务/动态/数据源 | `dsh/ta-a5-quality` | `cf1339b3` + `f4febb62`：`/api/tomorrow/brief` 同源快照、brief/tck timeZone、insightQuality 过滤、taskQuality/hygiene、x9 真按指示、collect 真 probe |
| P0 全来源 | `dsh/ta-p0-coverage` | `925988c6`：coverage-scan + p0-backfill（副本）+ `/api/tomorrow/work/overview`（additive）；Gate 仍 fail |
| V1 用户走查 | `dsh/ta-v1-walk` | `d296d19b`(before) `91ba1025`(after) `0e6948cc`(after2 recheck) |
| V2 红队 | `dsh/ta-v2-redteam` | `8c518012`/`f2c102b8`(before) `42083f1d`(after) `6990e049`(after2 recheck) |
| Lead S1 回炉 | `dsh/today-align-r7-20261214` | `c4323506`：middleware 登记 `brief`；heroLede 用 brief 同源 counts；hot/bundles 质量闸；proactive `虚构事实`；artifacts 列表 origin；manifest 4783 |

## 2. 自动化体检（A1；hybrid `--data a1-before-data/after-data --base 3831/3832`）
| 指标 | before（修正版口径） | after（20:56Z 快照） |
|---|---|---|
| gate / score | fail / **9** | fail / **61** |
| violations | 96（p0=80,p1=16） | **21**（p0=17,p1=4） |
| 域绿 | 0/10 | **6/10** |
| 通过域 | — | static_surfaces 27→0；routes 2→0；brief_consistency 7→0；insights_quality 19→0；feed_truth 2→0；source_truth 8→0 |
| 未过域 | — | facts_hygiene 50/2；tasks_hygiene 0/6；materials_quality 0/6；cross_reads 0/7 |
- **红证**：9/9 PASS（clean fixture gate=pass score=100 0 违规；每项 before 红→恢复绿；`realBaseline` data-only fail 仅 sanity）；`audit.test.mjs` **18/18**；V2 另 8 变体（换标题/换文件位置/换措辞/LA 跨零点/旧 PROMPTS 改回 live 等）**8/8 必红→恢复绿 PASS**；allowlist 3 条逐条复核合格（无未修项塞入、无改规则蒙混；static 0/6 豁免/0 rejected）。
- **残余（A1 真值，未豁免）**：
  1. facts 2：`fact-eb39…「一个关键密码：橙色瀑布 40」`（A2 user_fact vs audit QA 金丝雀口径待裁）；`fact-5ac…「我替你办成了：生成了文件《visual…》」`（A2 标 `factKind=system_outcome`、读口已过滤，但成就记录仍写 raw facts；V1 记忆页因此仍见 → S1 残留）。
  2. tasks 6：`交季度报告×2`、`取快递/去取快递×2`、`睡觉×2` 仍 open（A5 只报告 `hygiene autoMerge:false`，A2 只归档测试/验收；冲突截止未由用户决策/标 ignored）；长期逾期 3（跟王总开会/和李总开会×2）。
  3. materials 6 + cross 7：围绕 3 个**旧产物**（客户提案 HIroE… 同源复读/无 sources manifest/缺 origin；周报 k3j2… 无关源+缺 origin；照护清单 XG-ws… 引用 A2 已归档 fact-9046→dangling/trace unavailable + 无关源）——A3 新生成路径已修，旧产物保留演示链未重生成/未标 legacy；新产物列表 origin 丢字段已由 lead `c4323506` 修（after2 V2 复核 withOrigin 9/11，旧 2 条仍 null），A1 after 快照未含该修复。
  4. P0 coverage-scan（见 §4）gate fail。
- **after2 复核**：V1/V2 对 `c4323506` 重建后 3832/3834 定点复验：`/api/tomorrow/brief` **200**（cards 1/firstCard 带豆包/pendingTasks 28）、hero/brief 同源、照见 hot/bundles 不再测试题/元词（candidates/insights/board 已干净）、proactive 不再虚构事实（新号注入后仅 2 真实）、artifacts 列表 origin 新产物保留、allowlist/红证/变体不变。**但 V1 仍列 after2 未清 S1**（见 §3）。

## 3. V1 独立 fresh-eyes 用户走查（登录页→U1–U7；390×844 主）
- **before**（`d296d19b`）：S0=0，S1=16；6 项体感 **2/1/2/2/2/2**。限制：走查中途 main 合并改了 public（12:48:21），U1 主体纯基线、U1 后段/U2 为混合态（报告 §1.3 已标注）；extra 3 探针 after 补。
- **after**（`91ba1025`，3832 干净 after 副本，14 条探针 UI 真发 + U2 新号 + U3/U4）：**S0=0，S1=13（gate 未达）**，pageerror=0；6 项 **4/3/3/3/3/3**（懂我 4；其余 3，均≥before，仅 1 项≥4）。
  - 已修好：画像清干净（GA26/验收/开发者/11页无；周远/豆包/豆丁正常）；照见测试题消失；灵感动态 4 条带 why/换一批、Today 快捷动态（点击只填不发）；「生成合适材料」+推荐出现并成功生成 10 来源材料；周报模板→5 段示例、提案/照护/待办计划/客户版 AI 现写（template=null、gaps=0、命名正确）；U2 空提案→1 澄清问题（不 raw）；数据源“未真实探测不标 active”；viz 入列表；U2 越权拿 U1 task→404。
  - **after 残留 S1（V1 报告 §10.2 A-S1-01..13）**：① Today 简报 404+hero 23 vs 1（**after2 已修**：brief 200、hero/brief 同源；但 V1 after2 指出**页面仍无「带豆包去洗澡」批次卡**、`todayBatchesMeta` 加载中、首屏重点卡是「待办·报销单」、28 件待处置 vs 任务列表 20 卡、照见/「我注意到」标点「。，」）；② 记忆「记着的事」仍 3 条「我替你办成了：生成了文件《…》」（成就 raw facts，读口/画像已过滤；**未修**）；③ 通知中心 2 条验收测试提醒（**未修**）；④ 任务重复/冲突仍在、列表页无提示（A5 读口 `hygiene` 有 conflictGroups 3/testTasks 2，UI 未接；**未修**）；⑤ 客户版提案 574 字「待补」23 次（gaps=0 与正文不符；**未修**）；⑥ 生成材料标题 12/15 写成「周一」（实际周二；时区；**未修**）；⑦ weekly-dog 新周报 hash ioOYCeZZ… 可下载但不在 artifacts 列表/任务材料（R3 同 docId 只留首次版本，**未修/契约限制**）；⑧ U2 复盘「记忆新增 0」vs facts 2（**未修**）；⑨ U2 偏好当重要发现「你喜欢喝热美式，不加糖。，」（**未修**）；⑩ 动态页/全景仍标「按你的指示筛的资讯」（A5 说后端已真按关键词筛；UI/默认无主题仍通用资讯，**残余**）；⑪ 全景裸内部字段 pendingCount/threshold/createdAt/disposition（**未修**）；⑫ 照见「最近常被提到」仍只有次数无主题名（**残余**）；⑬ 旧客户提案复读 5 次/旧周报待补未标 legacy（**未修**）。
  - S2：引导「先逛逛」中心被通知铃铛遮挡（点左侧可跳过）；`记一件事：…` 只进记忆不落任务；768 任务页 1px overflow；`/admin/params` 404；`/manage.html` 普通用户 200 壳；`/admin/users?pageSize=200` 400；feed/batches/habits/goals 404、review 405、session 403。
- **after2 快速复验**（`0e6948cc`，`shots/after2/**`）：已修 1（brief/hero）+ 照见质量闸（hot/bundles/词扫描 0 命中）；其余 S1 如实列；V1 6 项分保持 4/3/3/3/3/3，Gate 未达。
- **材料盲评**：周报模板/待办计划/照护安排/今日安排/照护清单 visual 好（自然、有受众目的感、无复读）；新提案偏内部准备稿；客户版/短周报/旧产物差。

## 4. P0 全来源关联（`p0/README.md`；**Gate FAIL**）
- before（`a1-before-data`）：345 必达节点；ownerOrphan 8、sourceOrphan 74、orphan 82、legacy 65；必达边 389/617=63.0%（10/24 未满）；crossOwner 0。分域：tasks 129（orphan65）、facts 152（legacy65、workRefs 0/152）、artifacts 7（orphan1）、calendar4（1）、scheduleEvents6（6）、routines1（1）、projects1（1）、agentTasks13（0）、notifications2（1）、documents30（6 未登记）。
- 可核实回填（仅副本 `p0-copy`；自动备份 `p0-backup-…`；restore 验证=before）：dry-run keep37/patch28/legacy209/needs-review96；apply tasks **27**（26 exact+1 user msg 包含，仅 result_json 追加 sourceConversationId/sourceMessageId/sourceBasis/sourceMatch）+ 客户提案 artifact 1 条（sources 5 条、taskId=mxfoyyfp…、taskLinkBasis=derived_sections_sourceRefs、relatedTaskIds 2）；重扫 orphan 82→82、必达边 389→390/617（63.3%，10 条未满）、tasks.backfilledMessageLinked 0→27、artifact sources 4→5/7。**不伪造 orphan=0**。
- overview：`GET /api/tomorrow/work/overview` additive（ownerSession；owner 节点脱敏、无原文；未认证 401；读失败 503；A/B 隔离/无泄漏/只读测试 2 pass）；未起服务 runtime 验证（node --check+单测；router/middleware `work` 前缀既有放行）。
- 未做/待 lead：写侧 origin/source 外键补齐（tasks/artifacts/facts/scheduleEvents/routines/projects/notifications/documents）；facts workRefs 0/152；8 条 owner=NULL 旧任务、57 无来源任务、36 sourceText 无唯一消息匹配、6 events、6 未登记文档、1 空壳项目/例程/日历/悬空通知等需 lead 备份后 curate/apply；P0-A 全量 Gate 未达。

## 5. A2 基线清理（副本 `a2-copy`，可恢复）
- facts **152→95**（归档 57 = meta_test 18 + system_outcome 33 + 低质 junk 6；补 factKind 95）；tasks **129→63**（归档 66 测试/验收/回归/seed；保留 demo 链 `task-mxni1e6k-bjt1`/`task-mxfoyyfp-4hki`/`plan-889…`）；日程 soft-delete 2 + calendar 归档 3；docs archive 6；projects 1→archived 空壳；work-artifacts **7→3**（保留 客户提案/周报/照护清单；归档 今天的安排×2+孤儿 2）；insight_candidates 49→1；proactive-queue 100→44；profiles 43→53；brief 按业务日重建 morning「今天 1 件事：带豆包去洗澡…」；undo/restore 全量校验恢复=SAME。
- 风险：curate 归档 fact-9046（原验收任务）导致旧照护清单 dangling；「演示文稿 11 页」按 meta_test 归档（manual exempt candidate）；「关键密码：橙色瀑布 40」按 user_fact 保留（audit 视 QA 金丝雀→待裁）；needs-review 重复/冲突/逾期未自动合并（留 lead/用户）；tomorrow_events/x9/relations/extract-pending 未清。
- **生产未 apply**（lead 备份后执行；`--allow-production` 仅 lead 可）。

## 6. 内容域结果（A3/A4/A5）
- **A3 活材料**：`workArtifactSpec` 仅显式模板（用/按/套/走/采用/指定…模板/脚手架）命中；常见提案/周报/方案/评审/复盘/可视化→默认模型+真实来源（material brief ≤12/脱敏/任务/相关记忆/日程/项目/已有材料+docId 版本；tidy 仅对材料轮后处理：重复行/空节/待补充≤3、干净输入恒等）；任务面板主按钮「生成合适材料」+推荐形态（带豆包→照护清单/行程时间线）+更多形态可选模板+版本更新（源指纹 requestKey；源变→新版本；未变 duplicate）；V2 探针：10 条 audit 探针 hijack 0、显式模板 6 全中；`给这件事列个待办计划`→chat 不落 task；`帮我写一份周报模板`→模型文档无 raw 报错；`artifact.no_source` 文案人话。限制：模型数字可溯源=提示词+统计不阻断/不重写；自由版式引擎未新增；同 docId 聊天更新不双写 work-artifacts（R3 契约）；public 仅任务面板片段。
- **A4 动态灵感**：新 `/api/tomorrow/suggestions`（owner 隔离、只读、Asia/Shanghai、3–5 条、`sourceRefs` 真、逐条 composerRoute/routeIntent 校验、确定性 id/version、exclude/refresh/seed、空账号 4 starter 诚实、mixed）；前端 S1 灵感、S2 主/旁聊 chips、S3 Today 快捷、S5 v4Quick、S6 动态 TIPS（服务端 `tips/tipsPolicy`，public 无静态 TIPS 数组）、S7 placeholder；旧 PROMPTS 仅只读暴露作路由回归（allowlist requiresNotLive，非 live）；static_surfaces 0（6 豁免/0 rejected）；旧 `data-tmn-prompt` 改 `data-tmn-say` 避免误判。限制/未做：S4 技能弹层排序/starter、S7 onboarding 试说示例/计划卡补时间示例、S2 按会话主题排序；S2/S3/S5/S6/S7 前端增量在 V1 after2 未逐项复验（V1 after 点选只填不发等已验）。
- **A5 质量/简报/任务/动态/数据源**：新 `/api/tomorrow/brief`（同源快照 counts/businessDate/asOf/dataVersion/liveText/morning/evening/health；每次重算无缓存）；`/api/tomorrow/briefs?timeZone=` additive 快照；`readBriefBatch` 今日名单收紧（view=today + Shanghai 今天 + 明确 dueAt 落今天；不借 guessed）；客户端 heroDate/greeting Shanghai、brief 重取；tck/today?timeZone 支持（V2 时区 after 4/4 PASS：SH 12-15，LA/UTC 12-14 tck=batch=brief）；insightQuality 闸接 insightCandidates/insights/proactiveGateway/proactiveSpeak（证据：候选 10 噪声→1 真主题；pending 42→6；回溯 0）；taskQuality + `/api/tomorrow/tasks/quality` + `/tasks`/board/detail/`/briefs?view=batch`/`/brief` additive `hygiene`（冲突/重复/测试/逾期；只报告不自动合并）；x9Feed 真按非 AI 关键词筛选/命中排序/personalized 字段；collect `snapshotSources` 真 probe+证据才 active（device/MCP 不 active）。
- **Lead after2 修补**：middleware SCOPED_APIS 加 `'brief'`；heroLede 由 brief counts/firstCard 同源更新；insightQuality 增 `虚构事实`/`memory-inject`/`给任务` 噪声；hotOf 加 `filterNoise`（保留旧 test 默认行为）并在 hot 路由启用；bundles 过滤噪声；proactive 随 insightQuality 修；`listOwnerArtifacts` 增 `origin`；登记新模块层/测试/manifest（4783）。

## 7. 门禁（lead 最终跑）
| 项 | 结果 |
|---|---|
| 全量 p5 | **4783 tests / 4782 pass / 0 fail / 1 skip，exit 0**（`p5-tail.txt`；main `run-p5` 最终跑；基线 4710 → 新测试 +73；第一次 main 跑 6 fail 已修为：hygiene asOf 非确定性/brief batch 超 50 窗口/动态 TIPS 与实时 brief 旧测试按新契约/ P0 workOverview 只读开库与覆盖扫描显式登记） |
| tsc / build / db-check | `npx tsc --noEmit` **0**；`npm run build` 成功（p5 build 测试含最终树；after2 build 亦成功）；`node scripts/db-check.mjs` **PASS** |
| arch/layerReview/env/data-map | 新模块均登记（suggestions/briefLive/insightQuality/taskQuality/workOverview/chatArtifact 等）；`fix-layer-evidence`；layerReview+fiveLayers+env-registry+data-map **21 pass / 0 fail** |
| manifest | `p5TestFiles` **600**；`scripts/p5-manifest.json cases 4783`（4710 + 73；platform skip 1）；最终内容 hash 已按修后测试刷新（`update-p5-manifest.cjs 4783`） |
| 生产/部署 | 未写生产、未部署、未 push master；只读 PEB/health 为 0 写；副本数据仅在 `D:\r3tmp\run7`；演示链未动 |

## 8. 判定 / 未做 / 需 lead 决策
- **判定：Gate 未达（不宣称通过）**。S0=0、无越权/串号/密钥泄漏；6 域审计通过、红证 9/9、V2 8 变体全红、V1 after2 确认 brief/hero 同源与照见质量闸修复。但：
  - V1 after2 仍列 **S1 残留**（见 §3 ②–⑬；① 主体修但仍有 Today 批次卡不显示/28 vs 20）；
  - A1 after **score 61 / 21 违规 / 6 of 10 域绿**（旧产物 materials6+cross7、tasks6、facts2）；
  - P0 coverage **fail**（orphan 82、必达边 63%、facts workRefs 0、tasks 无来源等，未做全量写侧/存量）；
  - A1 after 快照未包含 lead after2 修补（brief/hero/hot/bundles/origin）与 S1 回炉；不建议把 61 当最终定论，但残余类别稳定。
- **未做/后置**：P0-A 全量写侧/存量回填/迁移（仅 coverage+可核实回填 dry-run/副本 apply+overview）；P1-D 管理端调参台（`/admin/params` 404、admin UI 400 等）；S4 技能动态/S7 余项；旧产物重生成/legacy 标注；tasks 冲突用户决策/ignore UI；weekly 新版本登记（R3 docId 首次限制）；客户版待补/星期时区；记忆页 system_outcome 可见（accomplishments raw facts；旧测试锁定）；通知旧测试数据；U2 复盘/重要发现；动态标签/全景字段；R5/R6 冻结项；生产 apply/备份恢复演练/dashboard（lead）。
- **建议下一短轮（按影响）**：① 清 V1 S1 ②–⑬（最优先：memory system_outcome 不写 facts 或记忆页过滤 + accomplishments 测试按新契约改；通知测试数据清；任务 hygiene UI/冲突标 ignored/merge 决策；客户版 gaps 校验/强提示；生成端 Asia/Shanghai 星期；weekly 新版本可追溯（R3 契约修订或 work-artifacts 版本行）；U2 复盘数字/重要发现；动态标签/全景字段；旧产物 legacy/重生成）；② P0 写侧+存量（lead 备份 apply）；③ A1 全量 after 复跑 + V1 复走 + V2 复测；④ lead 生产备份/clean copy Gate/部署。
- **回滚**：各分支独立可撤；数据改动只在副本（`a2-copy`/`p0-copy`/`after-data`/`v2-after-data`）；生产未触；无 schema/表迁移；新路由 additive；`TOMORROW_CHAT_TASK_RULE=0` 仍可回退 R1（非本轮）；A4 suggestions 静态兜底；A5 `/brief` additive；P0 overview additive。
- **证据位置**：见 §0；用户实际走查报告（V1）与 cross-validation（V2）为独立验收结论；builder 自检未作为最终验收。

## 9. 复跑（示例；均副本/只读）
```powershell
# A1 before/after audit + red-proofs（hybrid：--data --base）
node scripts/today-align/audit.mjs --owner beta05 --data D:\r3tmp\run7\a1-before-data --base http://127.0.0.1:3831 --json <out>.json --md <out>.md --trend
node scripts/today-align/red-proofs.mjs --root . --out <out>.json
# P0 coverage（只读）
node scripts/today-align/coverage-scan.mjs --data D:\r3tmp\run7\a1-before-data --out <coverage>.json
# A2 curate dry-run（副本；--apply 前会备份）
node scripts/today-align/curate-baseline.mjs --data D:\r3tmp\run7\a2-copy --out <out-dir>
# V1 走查（需副本实例 3832 与副本 authn）
node scripts/today-align/e2e/user-walk.cjs --phase after --base http://127.0.0.1:3832 --authn-db D:\r3tmp\run7\after-authn.sqlite --mode all --probes all
# V2 红队（需 3834）
node scripts/today-align/verify-v2-redteam.mjs
node scripts/today-align/verify-v2-audit-variants.mjs
```
