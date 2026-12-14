# 第三轮 · 记忆收口（T1 语义补偿收尾 + P0-A 工具循环 + P0-B 冲突对账）· 证据

> 分支：`dsh/memory-recall-compensation`（基线 `origin/master ecf9211b`；T1 WIP checkpoint `db2ff677`；本批提交见分支 HEAD）。
> 范围：T1（conceptLexicon / topicCatalog / topicBrowse / 回填 / memory_search(topic) / list_memory_topics / R7 / key-tags-importance / 污染过滤）收尾 + P0-A 工具循环 + P0-B 冲突对账 + 高敏按需核对 + 回填演练。
> 边界：不改 `public/**`、不合 Muse、不写生产 `C:\todaycap\view-data`、不部署 3803、不 push master。全部数据副本：`D:\记忆工作台\.tmp\evidence-r3-data`（生产 06:49 PST 快照只读拷出）；
>   in-process 证据用 `D:/r3tmp/r3-evidence-work`、`r3-evidence-drill`；真机用副本 `D:/r3tmp/run2/data` + 独立端口 3818（真实模型）。
> 契约：[2026-12-14-记忆收口-第三轮-契约增补.md](../../plan/2026-12-14-记忆收口-第三轮-契约增补.md)。

## 0. 文件
- `evidence.json`：机器可读全量证据（T1 表/高敏/工具链/P0-B 冲突+演练/回填/P0-A 汇总）。
- `real-6x2.json`：3818 真机 6 问 ×2 的每次运行（loop/tool 事件、答复、耗时）。
- `real-p0b-drill.json`：3818 真机 P0-B 演练（新说法→模型 update_memory 更新 v2→画像重生成→再问→health.loop；含历史版本）。
- `backfill-dryrun.json` / `backfill-apply.json` / `backfill-rerun.json`：回填脚本副本演练（见下）。
- `p5-tail.txt`：最终 p5 结果尾部。
- 复跑：`node scripts/evidence-memory-closure-r3-20261214.mjs`（只读写副本；需先有 `D:\记忆工作台\.tmp\evidence-r3-data` 与 `D:/r3tmp/r3-real-6x2-b.json`、`r3-p0b-drill.json`；真机脚本见下方命令记录）。

## 1. T1 · 基线 vs 新（beta05，61 条 active 非污染事实 / 22 问）
| 指标 | 基线（origin/master：contentHits 词面/R1–R5，概念关） | 新（T1 默认开：概念+R7+预留/污染过滤） |
|---|---|---|
| 自动注入上下文命中（【本轮查到的记忆】含目标） | **12 / 22** | **22 / 22** |
| 开发集 12 问 | 8 / 12 | 12 / 12 |
| 留出 6 问（我家在哪个城市/我有什么忌口/去哪儿出差/小狗叫什么/喜欢什么咖啡/睡得好不好） | **3 / 6** | **6 / 6** |
| 补充 4 问（对象是谁/老家在哪/几点起床/不吃什么） | 1 / 4 | 4 / 4 |
| 仅因 T1 新命中（基线上下文未命中→新命中） | — | 10 问：我住在哪个城市、我平时爱喝什么、我开什么车、我是做什么工作的、我家在哪个城市、我有什么忌口、我睡得好不好、我对象是谁、我老家在哪儿、我不吃什么 |
| `memory_search` 工具（无 semanticHits 的 hybrid） | 22/22（词面/原话本身能命中） | 22/22（多概念路；`concept.used=true`） |
| 哪一路带出目标（新上下文） | R1/R4/R7 等 | 13 问含 **R7-概念相关** 命中条目；R4 内容相关 17、R1 图谱 3（按命中条目计数，含重叠） |
| top5 里命中目标条数 | — | 1 条×12 问、2 条×5、3 条×4、4 条×1（其余为同主题邻近事实；见 `t1.table[].precision`） |

- 关键修复：`我住在哪个城市`（0 词面重合）基线上下文 miss → 新 **R7：我已经搬家到西安了**（首条另含 identity 事实，带 slot 注记"所在城市/工作已有更新说法"）。
  `我有什么忌口` → R7 三条过敏事实；`我睡得好不好` → 睡眠事实；`我开什么车` → 沃尔沃；`我平时爱喝什么` → 美式。
- `我是做什么工作的`：基线 miss（R1 把「工作」主题 5 条占满）→ 新 R7 预留 2 席，R1 主题 3 条 + R7 2 条（含「产品经理」）→ 命中。**R1/R4 仅在有概念命中时各让出至多 2 席**；无概念命中时 reserve=0，R1–R6 逐字一致。
- 噪音（3 问）：`今天天气怎么样` / `帮我写个周报模板` / `明天几点开会` → `expandQuery.triggered=false`、概念命中 0；基线词面/日期/原话路仍可能返回无关条目（既有行为，非概念扩展；`t1.noise` 如实列出，不当作 T1 命中）。
- 主题目录：61 条 → 10 主题，`buildTopicCatalog` **177 字**（UTF-8 ~450B，≤480 字上限/≤600 硬上限）；真实计数排除失效/污染；内容例：`工作(23) 其他(10) 日程安排(6) 健康运动(6) 居住生活(5) 饮食(4) 家人朋友(4) 学习成长(1) 出行旅行(1) 钱和消费(1)`。
- 工具链（真实 `prepareOwnerReply(...).toolContext` → `executeTool`）：
  1) `list_memory_topics` → `记忆主题（共 61 条主题记忆，10 个主题）：工作(23) …`；
  2) `memory_search {topic:'居住生活'}` → 主题「居住生活」下 5 条（含 沃尔沃、`编号 fact-…` 可追溯）；
  3) `memory_search {query:'我养的那只小狗叫什么'}` → 概念命中（柯基/橘猫/猫叫小花），`data.concept.used=true`。
- 高敏（14 条带 sensitivity 标签：health/identity/others 等）：
  - 中性问（`你好`、`我是个什么样的人`）：画像/【关于你·画像之后新记的】/【记忆索引】中命中标签敏感事实 **0 条**（`sensitive.neutral[].leak=0`；原话区不属于画像/常驻）；
  - 当轮问到：`我有什么忌口`→三条过敏、`我睡得好不好`→睡眠很差、`我开什么车`→沃尔沃、`我住在哪个城市`→搬家到西安、`我平时爱喝什么`→美式，全部出现在【本轮查到的记忆】（无 tool loop 也命中）。
- 污染过滤：beta05 66 条中 5 条「我替你办成了：…」（subject=agent）不进召回/目录/主题读/工具/本轮上下文；不删库，`/api/tomorrow/memory/about-me` 仍保留（见 §5 备注）。

## 2. P0-A · 工具循环
### 2.1 真机（3818，真实模型；6 问 ×2，`real-6x2.json`）
- 12/12 次 HTTP 200；**`loop.hard_stop` 0 次；只回"步数上限"的答复 0 次；loop.round 0 次（0 次工具空转）**。
- 全部按正确答案答复：
  - 我住在哪个城市：#1「西安。12 月 11 号你说的，一直没变过。」#2「你现在住在西安。」
  - 我开什么车：#1/#2 沃尔沃 XC60 沪K88888（#2 还指出 12-12 的沪K11111 已按新的一条为准）
  - 我有什么忌口：#1/#2 芒果/海鲜/花生过敏
  - 我睡得好不好：#1/#2 引 12-03「睡眠很差，每天不到 5 小时」，并如实说这周没说准
  - 我老婆叫什么：王丽（两次）；我平时爱喝什么：美式不加糖（两次；修复了此前被 12-10 旧原话带成"拿铁"）
- 对照：修复前同一副本/旧构建首跑「我住在哪个城市」曾 loops=3、approaching_limit；新构建在【记忆冲突对账】+ R7 后直接零工具命中（根因是已经给到上下文，不需要再查）。
- `health?detail=1` → `loop:{warnTotal:1,hardStopTotal:0,warns:{approaching_limit:1},hardStops:{},fallbacks:{},lastAt:...}`（该 warn 来自演练轮；只读增量）。
### 2.2 单测锁定（`chat-tool-loop*.test.mjs`、`memory-recall-r3.test.mjs`）
- T2：3 轮不同参数工具 → 超限 → `loop.hard_stop {fallback:'model_final'}` + 第 5 次**无工具**收尾正常答复（不再只回步数上限）。
- T2b：收尾模型空正文 → 确定性用已拿到天气工具结果作答（`fallback:'tool_results'`），仍有 `loop.hard_stop`。
- T3：两轮同工具同参数 → 第 2 轮不执行，`loop.warn {reason:'same_tool_repeat',action:'reused',round:2}`，`turn.completed.tools=['weather_get']`（只执行 1 次），正常答复。
- T4：`HARD_STOP=0` 仍机械封顶（走无工具收尾），事件为 downgraded loop.warn（含 fallback）。
- sideeffect：两轮同参 task_create/generate_document → **只执行 1 次**（不再重复副作用），warn action:reused；同轮两个同参 task_create 只执行 1 次；不同参数不误报 same_tool_repeat。
- handoff：hop 上限/回环/不绕过 max_turns 不变；超限后新增 1 次无工具收尾（3 次模型请求）。
- 其余 loop 锁定（T1 多步链/T5 billing 多轮 phase/T6 默认关零回退/T7 预算/T8 policy+backfill）全绿。

## 3. P0-B · 冲突对账（西安 vs 杭州 / 美式 vs 拿铁）
### 3.1 根因（代码级 + 数据时间线）
- 12-10 18:38 CST（conv `ga-mem`）「我上周搬到杭州了，住在西湖区…」无「记住」；`.env.local` **没有 `TOMORROW_MEMORY_AUTO_COMMIT`** → `autoCommitEnabled()=false` 不直写；当次抽取未留下 pending（`extract-pending.json` 只有 1 条无关；现在 `withoutKnownFacts` 对该句 fresh=1，不会过滤它）→ 没进 facts。
- 12-10 当时 facts 没有「居住地」旧事实（`我叫周远，在杭州做产品经理…` 是 12-09 的 identity，不是居住地槽）；M1 `reconcileStatement` 只在「新说法 vs 当时现有事实」触发 → 无可对账、未 supersede。
- 12-11 20:59 CST「我已经搬家到西安了」来自 **`记忆页 · 你改的画像`**（`createdAt 2026-12-11T12:59:35.849Z`），**比 12-10 原话晚**；记忆页直接写事实，不会回看旧原话对账；画像 12-14 08:56Z 重生成写「西安」。
- 同类：12-10 09:22 CST「不对，我喜欢的是拿铁，不是美式」未改 facts；12-11 15:20 CST 原话「我平时喜欢喝美式咖啡」又说回美式 → 时间线最新是 **美式**（与 fact 一致）；旧 12-10 拿铁原话仍在 episodes 被检索 → 之前真机答"拿铁"。
- **结论**：不是数据被删/覆盖，而是写入侧缺确定性更正入口 + 读路径无时间线对账。按证据时间戳：**12-11 20:59 的西安晚于 12-10 原话杭州 → 现状是西安**；**12-11 15:20 的美式晚于 12-10 拿铁 → 现状是美式**（画像与新口径一致；旧原话是"旧值"来源）。
### 3.2 读路径（`evidence.json.p0b.before`）
- `detectFactEpisodeConflicts`：居住地 → `currentValue=西安, currentSource=fact, currentAt=12-11T12:59:35Z`；staleEpisodes=8（按时间倒序：杭州@12-10 18:38、上海@12-08…）；咖啡 → `currentValue=美式, currentSource=episode, currentAt=12-11T15:20:53Z`；staleEpisodes=1（拿铁@12-10 09:22）。
- `context` 每个 prompt 顶部注入【记忆冲突对账·按时间线以较新的为准】（193 字）：明确"以西安为准/杭州已过时；以美式为准/拿铁已过时；不要反问哪条是现在的；如用户又更正按新说法"；`memory_search` 尾附同一提示并逐条标注过时原话/事实（`conflict:{used:true,...}`）。
- 画像（summary）：`readSummary` **fresh**，文本含 西安/美式、不含 杭州/拿铁（`summaryHas`）→ 无需抑制；若未来出现"原话比事实新"，`conflictSuppressProfile` 会暂停画像内联并提示以新说法为准（单测覆盖）。
- 真机：6 问 ×2 中 `我住在哪个城市` 两次都答 **西安**（修复了首跑一次答杭州、一次答西安的抖动）；`我平时爱喝什么` 两次都答 **美式**（修复了答拿铁）。
### 3.3 写路径演练（副本）
**(a) 真机（3818 新副本，`real-p0b-drill.json`）**：说「我搬到杭州了，不是西安了」（无「记住」、AUTO_COMMIT 关）→ 模型在冲突提示下调用既有 `update_memory`（逐字 quote + 版本 CAS）→ 旧事实 v1「我已经搬家到西安了」→ **v2「我搬到杭州了，不是西安」**（`history` 保留 v1 create + v2 update；`factId=fact-6794bbe7…` 不变）；
→ 随后 `summary` 重生成 `state=fresh`，文本「…你在杭州做产品经理，并明确说自己搬到杭州了，不是西安」；
→ 再问「我住在哪个城市」→「杭州。你 12 月 14 日说过「搬到杭州了，不是西安了」，我按最新这条记着。」；`hard_stop` 0；
→ 模型抽取另外入了 3 条同义 pending（`用户已搬到杭州居住…` 等，无 conflictWith；待用户确认/可由 lead 清理）；`health.loop` 同上。
**(b) 进程内（`evidence.p0b.drill`，独立副本 `r3-evidence-drill`；不经过模型，验证确定性兜底契约）**：
- 旧原话 12-10 成都/杭州（at=12-10）→ `deterministicCorrectionCandidates` **不产候选**（`newer:false`，旧原话不覆盖新事实）；
- 新说法「我昨天搬到杭州了，不是西安了」(now) → 候选 `{text:'我搬到杭州了', topic:'居住生活', conflictWith:[旧西安 factId]}` → `addPending` 入队（带 conflictWith/correction）→ 模拟确认 `saveSubmittedFact`：
  - 新事实 `fact-…`「我搬到杭州了」active；旧西安事实 `expiresAt` 已过、`supersededBy=新factId`、仍在 facts（`stillInFacts:true`，历史保留）；
  - `readSummary` → `state=stale`（不再内联旧画像）；冲突对账居住地 → current 杭州（fact）；咖啡仍以美式为准（stale 拿铁）；
- 单测另覆盖：旧时间语句不产候选；同槽位（city）`slotUpdates` supersede；显式 importance/tags 校验；`conflictWith` 确认路径。

## 4. 回填（只副本）
- 副本 155 条 facts（18 actors 全量）：dry-run toChange=155；`--apply` 后 **key 155 / importance 155 / tags 150**（5 条无主题无概念词，tags 空数组不算缺失）；备份 `memory.json.bak-*` 生成；**正文/版本/时间/其它字段逐条 JSON 比对 changedNonStructure=0**；第二次 `--apply` **toChange=0/changed=0**（幂等，`idempotent.remainingToChange=0`）。
- 样例：`我已经搬家到西安了` → key 居住地，tags [搬家, 西安, 搬到, 搬去, 住在, 居住, 住址, 小区]，importance 4；`我对海鲜过敏…` → key 过敏忌口，importance 5；`我这周睡眠很差…` → key 健康作息；`沃尔沃` → key 车辆。
- 只在 `D:/r3tmp/r3-evidence-drill/backfill/memory.json` 执行；**未碰生产 `C:\todaycap\view-data`**。生产回填由 lead 决定（脚本默认拒绝 C:\todaycap，需 `--allow-production`；dual/sqlite 同步 `tm_memory`；本机生产 `tm_memory` 为空）。
- 回填不改 version/updatedAt，所以 anchors/quality 版本链不需重算；脚本只加字段，读取侧旧数据缺省兼容（单测覆盖）。副本实例 `/api/tomorrow/memory/quality` 200（total 66 themed 66…，见 `real-p0b-drill.json` 同环境的后续烟测）；`anchors` 未改动；未跑生产。

## 5. 备注 / 未做 / 风险
- **P1-D（记忆↔工作写入侧链接）、P1-E（判断留痕接管线）、P1-F（关系人 other/画像覆盖）本轮未做**（按卡顺序在 T1+P0 之后；本批先交 T1+P0-A+P0-B 供 review/合并；P1 下一批）。
- about-me：`subject=agent`「我替你办成了…」是产品特性（3818 副本烟测 `GET /api/tomorrow/memory/about-me` **200**，仍列出 5 条 agent 完成记录）；本轮只在聊天召回/目录/主题读/工具中不把它当"关于用户的事实"（不进 R1–R7/tool/目录计数），不删库；`everyTurn` 也不再注入 agent 完成记录（避免被当用户事实）。
- 概念词表是手工常见域（13 组 + 子簇），开放域/绕弯问法仍会漏（embedding 恢复后 R6+R7 合并）；噪音问句不触发概念但旧词面/日期检索可能返回无关条目（既有行为）。
- `我是做什么工作的` 修复依赖「概念命中在场时 R1/R4 各让出至多 2 席」；若未来调整权重/席位需重跑 `scripts/evidence-memory-closure-r3-20261214.mjs`。
- 生产 `.env.local` 未设 `TOMORROW_MEMORY_AUTO_COMMIT`：新说法默认进待确认候选；本轮真机模型选择用 `update_memory` 直接更新（逐字 quote）是既有工具契约允许的路径。建议 lead 评估是否在部署环境开启 `TOMORROW_MEMORY_AUTO_COMMIT=1`（needs review）。
- 3 条模型同义 pending 未确认（待用户/lead 决定）；本轮不写生产，不改。
- 未改 `public/**`、未合 Muse、未部署 3803、未 push master、未提交密钥、未写生产数据。
- 已知旧测试适配（非削断言）：`memory-semantic.test.mjs` 顶部 `TOMORROW_MEMORY_CONCEPT='0'`（W1 语义隔离对照）；`memory-search-tool.test.mjs` 工具清单加 `list_memory_topics`；`chat-tool-loop*.test.mjs` 按 §2 新语义更新。详见契约 §6。

## 6. 门禁（本机）
| 门禁 | 结果 |
|---|---|
| `node scripts/run-p5.cjs` | **tests 4641 / pass 4640 / fail 0 / skipped 1**，exit 0（基线 4630 → +10 新测试文件 +1 T2b = 4641；`package.json.p5TestFiles` 584、`scripts/p5-manifest.json` cases 4641）；尾部见 `p5-tail.txt` |
| `npx tsc --noEmit` | 0 错误 |
| `npm run build` | 成功（Next 生产构建；注意隔离实例运行时不可同目录 build——最后一次构建前已停 3818，build 0；随后重启 3818 烟测：health 200、about-me 200、quality 200、「我是做什么工作的」→「你在杭州做产品经理。」hard_stop 0） |
| `node scripts/db-check.mjs` | PASS（batches 95 / widgets 545 / briefs 2 …） |
| archtest（fiveLayers / layerReview） | 全绿（新文件 5 个归层：conceptLexicon/topicCatalog/conflictReconcile/loopMetrics = shared-contract；topicBrowse = L3；`fix-layer-evidence` 锚定；旧 additions 行号已重锚） |
| env-registry | 全绿（新增 4 个 feature-flag：`TOMORROW_MEMORY_CONCEPT/CATALOG/STRUCTURE/CONFLICT`，owner dsh、default 1、beta、复核 2027-03-14） |
| data-map | 全绿（不新增存储文件；只增 facts 字段/内存计数） |
| flag-governance | 随 p5 全绿（未新增未登记 flag） |
| 真机 | 3818 副本 + 真实模型：6 问 ×2（12/12 正确、0 hard_stop）+ P0-B 演练（候选/更新、画像 fresh 杭州、再问答杭州）|

## 7. 回滚
`TOMORROW_MEMORY_CONCEPT=0` / `TOMORROW_MEMORY_CATALOG=0` / `TOMORROW_MEMORY_STRUCTURE=0` / `TOMORROW_MEMORY_CONFLICT=0` 可分别运行期关闭回旧行为；代码回退本分支提交（无数据迁移；回填只加字段，备份 `*.bak-*` 可恢复；已写入 facts 新字段旧代码忽略）。
