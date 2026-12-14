# P1-F 关系人（subject=other）按人聚合 / 画像覆盖 · 评估与最小落地（2026-12-14）

状态：**只读评估 + 最小只读 API 落地；prompt / 常驻 / 索引 / 画像口径均未改**（未编辑 `chat/context.js`、`summarySources`、`tier.js`、`summaryService.js` 等现有业务文件，未写生产、未 commit）。

## 1. 结论

- 「我了解 X / 我了解谁」按人聚合**有中等收益**：现有 other 事实只按主题折叠进索引（可能只剩「共 N 条」+ 20 字摘要），且泛问「我家里人/我朋友/我了解谁/我认识哪些人」检索为 0 条（下表实测）；按人只读视图可直接回答「我记了谁、各几条、什么主题、最近何时」，不新增任何轮次 token、不破他人隐私红线。
- **本轮只交只读聚合 + 只读 API + 评估，不做注入**：默认不常驻/不进画像；不满足「证明泛问注入低风险」的条件（见 §4）。
- 图谱覆盖仍是瓶颈：beta05 的 10 条 other 里 7 条可聚合，但只有 3 条能归到 2 个仍有效关系节点（王丽 2、张总 1），另 4 条（李经理、王总×2、陈客户）因无节点/关系边已被 suppressed 落在 `unlinked`；另一账号 own-887fac0d 图谱完整时 4/4 条归到 3 人（妈妈 2、王莉莉 1、我爸 1），证明口径本身可用。
- 小账号 ensured 验证通过：1–8 条事实、无 memorySummary 的账号在 `REAL_MODEL_ENABLED=0` 下 `ensureSummary` 退避（`skipped:'model_not_enabled'`），不报错、不写画像，回退为逐条常驻且 ≤12。

## 2. 现状数据（只读副本：`D:\记忆工作台\.tmp\evidence-r3-data`，beta05 actor `own-29f1a908-…`）

- 事实 66 条：self 51、agent 5、**other 10**、taboo 0、denied 0。other 的敏感标签：3 条 `sensitivity:'others'`（爸爸钓鱼、老张跳槽、老张加班，sensitivityText=正文）；7 条 `normal`（王丽×2、李经理、张总、王总×2、陈客户）→ 可聚合 **eligible 7**。
- 关系边 17 条 → `personEntities` 6 人：张总、我妈、李总、王丽（aliases 老婆/媳妇/妻子/爱人）、老张（edges ended，statusText 前同事）、周工；王总/爸爸/我爸/女儿 的边为 `suppressed`，按现有语义不进人物节点；李经理/陈客户无节点。
- 画像：beta05 有 `memory-summary`（generatedFrom 39 条，仅 self）；`summarySources` 过滤 `subject!=='self'`，画像不含 any other（现状保持）。无 memorySummary 的小账号共 12 个（1–8 条 facts）。
- 泛问实测（副本上按 `chat/context.js` 同口径：injectableFacts → FTS 词面 + 概念路 + R1/R1b/R4/R7，`TOMORROW_RELATION_EXTRACT=1`）：
  | 问句 | retrieve 命中 | 说明 |
  |---|---|---|
  | 我家里人都有谁 / 我朋友 / 我了解谁 / 我认识哪些人 / 我认识的人 | **0 条**（phrase 0、concept 未触发） | 泛问完全靠碰词，无路由指向 other |
  | 我老婆叫什么 | 2 条 other（R1b 图谱关联人物） | 只有提到 name/alias 才走 R1b |
  | 我爸爸喜欢什么 | 5 条（R4 含爸爸钓鱼、R7） | 爸爸边 suppressed，靠「爸爸」词面碰巧命中 |
  | 我了解王总什么 / 王总是谁 | 2 / 3 条（R4 词面；「王总是谁」误带张总） | 王总边 suppressed，无别名路由 |
- 索引段：eligible other 已按现有 tier=index 进索引（如「[工作] 共 15 条（最近：…）」「[家人朋友] 用户的妻子是王丽」）；本次不改，R1b/索引现状保持。

## 3. 聚合口径（`application/relationProfile.js`）

- 只取 `subject==='other'`（self/agent 即使正文提到同一人也绝不进组）；owner 隔离：事实来自 `store.profileSnapshot(actor)` 再按 `actor` 二次过滤，关系边来自 `relationStore.grouped(actor)`，屏蔽规则按 actor 读。
- 人物节点 = `personEntities(edges, actor)`（非 suppressed；仅「我/actor→某人」边）；匹配键 = name + aliases（去空白/lower，**≥2 字**，同 R1b）；别名只展示、不匹配的情形：active label 且非唯一亲属称谓（同事/朋友/客户/医生/同行…），避免「我朋友小李」错归王莉莉；唯一亲属称谓（老婆/妻子/媳妇/爸爸/妈妈…）可匹配。
- 一条事实可进多个人物组（每人 count 各 +1；`linkedFacts` 去重计）；未命中任何人物 → `unlinked`（有界明细 + count，不臆造人名/关系）。`people` 只含**有可返回 other 事实**的人物；0 事实的纯关系名册仍走现有 `GET /api/tomorrow/relations`（`persons`）。
- 排除顺序：`invalid` → `taboo` → `denied` → `inferred` → `expired`（`expiresAt<=now`，含 supersede 后 `expiresAt=当时`）→ `suppressed`（theme/global/task 屏蔽规则，含整段/前 120 字正文命中）→ `sensitive`。敏感口径与 `isSensitiveMemory` 对 other 完全等价：显式 `sensitivity` 且 `sensitivityText===text` 以标签为准（非 normal 排除）；未标注/正文已改/标签失效一律按 `others_privacy` 兜底排除，宁严勿松。排除项正文不出现在响应任何字段（测试断言）。
- 有界：people ≤20、每人 facts ≤8、每段 text ≤200 字（code point，截断带「…」）、aliases ≤8×20 字、name ≤40、relation ≤20、topics ≤5×12 字、unlinked ≤8；超出只进 `count/omitted/counts`。按人排序 count desc → 最近 updatedAt desc → name；组内按最近 updatedAt desc。
- 响应（`object:'memoryRelationProfile'`）：`people[{name,aliases,relation,relations,depth,status,statusText,count,latestAt,topics,facts[{factId,text,topic,at}],omitted}]`、`unlinked{count,omitted,facts}`、`counts{otherFacts,eligible,excluded{…},graphPeople,peopleWithFacts,people,peopleOmitted,linkedFacts,attributedFacts,unlinkedFacts,factsShown,factsOmitted}`、`limits`、`generatedAt`、`rule`。

## 4. 注入策略对比（建议：本轮永不常驻；泛问注入/工具按需留后续，默认关）

| 策略 | 收益 | 隐私红线 | 成本/风险 | 结论 |
|---|---|---|---|---|
| A 永不常驻/不注入（现状 + 只读 API） | 视图可查、可解释；不改善泛问自动回答 | 不新增任何外发；other 不外发、不画像、不常驻 | 0 token；需调用方/UI 主动读 | **本轮采用**（只读 API；prompt 不变） |
| B 仅泛问（家里人/朋友/我了解谁/我认识哪些人…）按需注入**紧凑名单** | 补泛问 0 命中；名单（name+relation+count+topics）约数百字节 | 仅用户主动问「人」的轮次才外发；**不带事实正文**、不含敏感/已失效/禁忌/已屏蔽；不常驻、不写画像；他人姓名/关系仍是第三方信息，属外发到模型供应商 | gate 正则误触发/漏触发；图谱覆盖低（beta05 仅 2 人）；需默认关开关 + 不相关轮次零注入/排除项测试；名额/长度上限 | 后续候选；本轮**不启用**（未证明低风险 + 覆盖不足） |
| C 只读工具 `memory_relations` 按需 | 模型自行决定何时查；可只返回名单→再取单人详情 | 同 B；仅模型发起查询时外发 | 需新增工具定义/执行器/预算与审计；多一轮模型决策延迟 | 后续候选；本轮不做 |

建议：先补写入侧 `subjectRef`/关系图覆盖（李经理/王总/陈客户/爸爸），再考虑 B（**默认关开关**、仅泛问、名单不含正文、≤20 人、排除项与不相关轮次零注入测试）或 C；不应把 other 事实正文常驻或写进 `memory-summary`。

## 5. 隐私红线检查

- `tierOf(subject='other')==='index'` 未改；其他事实**未常驻**；`chat/context.js`、prompt、画像、`summarySources`、索引逻辑零改动；`summarySources` 仍仅 self。
- 新模块纯读、不写存储/不调模型；API 用 `ownerSession`（actor 只从 session，忽略 query 的 actor/owner；401/403 透传；失败 503 `demo.storage_error`、`Cache-Control: private, no-store`）。
- 敏感 3 条、禁忌/失效/否认/推断/被屏蔽条目均不返回（测试断言）；beta05 样例响应不含 3 条 `others` 正文，也不含任何 self/agent 文本。
- `unlinked` 只含「通过全部过滤的 other 事实」（≤8×200 字，仅 owner 可读），不是 prompt；如需更严可改为只返回 count（未做，保留核对能力）。

## 6. beta05 聚合样例与会话验证

- beta05：`counts.otherFacts=10, eligible=7, excluded.sensitive=3, graphPeople=6, peopleWithFacts=2, linkedFacts=3, unlinkedFacts=4`。people：王丽（count 2，relation 老婆，topics 饮食/家人朋友，facts 2 条）、张总（count 1，工作）；unlinked 4 条：李经理、王总×2、陈客户。
- own-887fac0d-…：`otherFacts=4, eligible=4, peopleWithFacts=3`（妈妈 2、王莉莉 1、我爸 1），`unlinked=0` → 图谱齐全时别名/多人聚合正确。own-113f95c2-…：3 条 other 全为 `inferred` → `excluded.inferred=3, eligible=0`（推断不返回）。
- 小账号 ensured（副本；`REAL_MODEL_ENABLED=0`、`TOMORROW_MEMORY_SUMMARY=1`；12 个无 summary、1–8 条 facts 的账号逐个调用 `ensureSummary`）：首次均 `state:'none', updating:true`；`summaryJob` 结果 `{ok:true, skipped:'model_not_enabled'}`；之后 `state:'none'`、不写 `memory-summary`；10 分钟内再调无 `updating`（退避）；`residentOf` = 1–4 条（如 own-5b074a99 2 条→2、own-87132b33 8 条→4=3 self+1 agent），全部 ≤12、无报错。测试另以 5 条新事实账号覆盖同一路径并验证 `buildInjection(profile:null)` 输出【关于你】、`profileInline:false`、逐条常驻 5 条。

## 7. 本轮落地文件 / 登记 / 验证

- 新增：`server/tomorrow/application/relationProfile.js`（L4 纯读聚合：`buildRelationProfile`/`relationProfileFor`/`RELATION_PROFILE_LIMITS`）；`app/api/tomorrow/memory/relations/profile/route.js`（GET，复用 middleware `memory` 作用域 + `ownerSession`，**不新增 env/权限**）；`server/tomorrow/relation-profile.test.mjs`（7 用例：聚合/别名/多人/other-only、排除与零泄漏、有界、owner 隔离、屏蔽接线、API 会话保护/形状/错误、小账号 ensured）；`docs/evidence/memory-closure-r3-20261214/relation-profile-assessment.md`（本文件）。**未编辑任何已有业务文件**。
- 需 lead 登记：`fiveLayers.mjs` 加 `additions.set('server/tomorrow/application/relationProfile.js', 4);`（route 由 `app/api/**/route.js` 自动 L5，无需另加）；`scripts/p5-manifest.json` 各清单纳入新测试并更新 cases 计数；无新 env 注册项。当前 `fiveLayers.mjs --list` 会把本模块列入 unclassified（另见并行任务 `application/workMemoryLinks.js`，非本任务）。
- 测试命令与结果：`node --test server/tomorrow/relation-profile.test.mjs` → **7 pass / 0 fail**；相关回归 `node --test server/tomorrow/memory-summary.test.mjs server/tomorrow/memory-semantic.test.mjs server/tomorrow/relationGraph.test.mjs` → **27 pass / 0 fail**；`node --test server/tomorrow/relations-route-contract.test.mjs` → **12 pass / 0 fail**。未跑全量 p5、未 commit/push、未写 `C:\todaycap`。

## 8. 未做 / 风险 / 后续

- 未做：上下文泛问注入、工具、图谱补边/回填、`summarySources` 扩 other、前端接入。未把 `unlinked` 事实按人名启发式猜配（避免臆造身份）；王总/爸爸因边 suppressed 不归组；老张因 model 标 `others` 被排除（符合红线，但若用户反问「老张呢」需先由检索/标签维护解决）。
- 风险：匹配为正文子串包含（同名/包含关系可能多归，测试未覆盖消歧）；名字≥2 字、单字称谓不匹配；显式 `normal` 标签是信任模型标注（若标错可能把他人隐私放进视图，但仅 owner 只读、不外发）；敏感兜底对未标注 other 全排除，覆盖率取决于敏感标签维护；屏蔽规则只支持 theme/global/task 的 topic/正文整段/前 120 字，不等同完整 `injectableFacts` + R1b 链路；视图只表明「正文提到该人」，不是语义主体判定。
- 后续若开 B/C：先补 `subjectRef`/图谱覆盖与标签维护 → 默认关开关 → 仅泛问的名单（不带正文、≤20 人、排除项/不相关轮次零注入/长度上限测试）→ 再谈模型工具。
