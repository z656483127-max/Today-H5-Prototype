# full-audit-①②线 —— DSH 自研代码找茬 + 全域关联链断点（严格只读）

> 审计：agent-77（lead 委派）· 2026-12-06 14:44–14:55（-08）
> 代码基线：`C:\Users\Administrator\Desktop\Today-H5-Prototype`，HEAD `f05c430`（master，`git status --porcelain`=0，审计开始时与结束时一致）；master 工作树不是部署目录。
> 运行部署：`D:\chatgpt today验证路径\demo-acceptance` → 3803（PID 42364，2026-12-06 14:10:04 启动，非 watchdog 启动）；运行数据 = `C:\todaycap\view-data`（`STORE_DATA_DIR` 由启动 shell 注入，非 .env 文件）；8091 语音桥 = `D:\chatgpt today验证路径\voice-bridge`（PID 16820，10:27:32 启动，代码为 12-03 旧副本）。
> 性质：**严格只读**。只做了文件读取、进程/环境文件读取、`GET /api/health`（200）与三接口开关判别探针（401），**未改任何文件、未跑测试、未重启服务、未调模型/TTS、未点 3803 业务接口**。报告只写本文件。
> 口径说明：写入时 cc 仍在活动（HEAD 最后提交 14:42:29；审计中文件 mtime 13:56–14:09），本报告以第 4 节哈希表为准；审计后文件若再变，结论需复核。

## 0. 结论（一句话）

自研件普遍有"测试/闸门/降级"意识，但仍有 1 处**请求体上限被 clone 预读绕过**（高）、运行态开关**无任何文件来源导致重启即回退**（中高）、TCK 内容寻址 hash 只覆盖 widget.mjs 造成**跨天同内容卡 manifest/反馈残留不一致**（中）、标签模型口与预生成**无时限/串行**（开闸后必超时）、任务页**改时间 CAS 空转 + 取消盲写**；全域链：labelProducer 已插电未开闸，四轴只有 domain/urgency 被消费，三源默认关且契约校验在默认链路空转，runCollectTypes 仍 0 生产调用，语音 B1 未修 / B2 文件已修但运行态未确认 / B3 已修 / B4-B7 未修。

严重度：**高 2 / 中高 4 / 中 12 / 中低 13 / 低 33 = 64 条**（逐条编号见各表；T-11 是"未发现 BYPASS"的残余风险记录、C-08 为正面证据，均未计入问题数；原 M-01 疑点已复核排除，见 §1.5）。

---

## 1. ① 自研代码找茬

### 1.1 TCK 后端（bundler / gate / host / store / pregenerate / labelFacts / sources）

| # | 位置 | 问题 | 严重度 | 证据 / 影响 |
|---|---|---|---|---|
| T-01 | `server/tck/bundler.mjs:84,92` + `server/tck/store/index.mjs:79-88,100-105` + `server/tomorrow/application/tckCards.js:314` | **寻址 hash 只覆盖 widget.mjs**，但包内还有 manifest.json / widget.css / widget.properties.css。`idFor` 把**日期**写进 manifest.id（`card.tck.<day>.<i>`；预生成 `card.<day>.<idx>`）。同一份内容隔天再生成 → 同 hash、`existing` 命中、`fs.existsSync(file)` 为真 → **包文件不重写**，索引 cardId 是今天的、包内 manifest.id 还是昨天的；若 CSS 候选变化而 JS 相同，新 CSS 被静默丢弃。 | 中 | 影响：`GET /bundle` 返回包与 index 记录不一致；mount 后 manifest.id 陈旧。当前前端只用 hash，故未爆雷，属"下一次用上 manifest.id 就中招"的地雷。 |
| T-02 | `server/tck/store/index.mjs:79-88`（dedupe 不清 feedback）+ `:166`（隐藏过滤） | 同 hash/同 owner 的旧记录被复用：**旧的 dismiss/done 反馈保留**，且记录被回改到今天。再次生成返回 `created:false` 但生成主流程把它当成功 item 返回 200（`tckCards.js:329-334`），`list` 又把它过滤掉 → **API 说生成了、刷新页面看不到**；`recentFeedback` 继续把旧 factIds 当回避。 | 中 | 复现路径：同素材隔天同模板卡；或用户 dismiss 后再次同内容生成。 |
| T-03 | `server/tomorrow/application/tckCards.js:238-255,307` + `server/tck/labelFacts.mjs:23-47` | 模型标签口**无 deadline、无 AbortSignal、逐条串行**（最多 20 条），且发生在 `deadlineAt` 计算**之前**（L311-312 才建 deadline）。开闸后每条一次模型往返（lib/llm 内部还有重试）可轻易超过 `maxDuration=120`（generate route L15）与 60s 软截止，**标签阶段超时后再进入生成阶段时 deadline 已过期 → 只能落规则模板卡**。另：缓存实例由路由每次请求新建（route L39），"进程内缓存"实际是"请求内缓存"。 | 中高 | 证据：`withModelLabels` 无条件 `await deps.labelFacts(need)`；`produceLabels` 无 signal 传入（labelFacts L35 未传 signal）。开关默认 0，暂未爆，但这是"开闸即慢"的结构问题。 |
| T-04 | `server/tomorrow/application/tckPregen.js:24-31,46-48,52-71` | 预生成**整点窗口**（仅 07 点和 17 点那一小时内命中），若整点窗口内进程整体不在线（如重启跨过整小时）则该批**无补跑**（旧 due 语义被替换）；每人串行且**无单人超时**，若某个 owner 的生成卡住（如 T-03），整 tick 后续 owner 全部饿死；`attempted` 占位一旦写入不因异常复位。 | 中 | 与 `pregenerate.mjs:267-286` 的合流注释"按窗口幂等"一致但是补救能力下降。 |
| T-05 | `server/tck/pregenerate.mjs:267-286` + `server-3803.js:200` / `server.js:200` | 部署入口调用 `runTckPregenerateTick({ store, collectFacts })`，而函数签名是 `{now, env, actors, deps}` → **两个实参被静默忽略**（死参）；`deps={}` 才恰好走生产委托路径，行为等价但"传 store 却没生效"是误导性代码。legacy `pregenerateForActor` 的 `store.save` 不带 `batchId/meta`（L190-196），若将来被注入路径启用，`list` 的 latest-batch 过滤（store L168-169）会把这些卡藏掉。 | 中低 | 与 xv-final 全域 N1 记录一致；建议清死参或改签名。 |
| T-06 | `server/tck/sources/contract.mjs:81-126` vs `server/tck/sources/index.mjs:51-81`、`server/tomorrow/application/tckCards.js:49-115` | 采集契约的 `validateFact/normalizeFacts`（校验、identityKey 去重、freshUntil 过期）**只在 connectorSource 里用**；默认三源与新增三源直出、不过校验。`classifyFacts` 用 `Date.parse(occurredAt)`，非法时间 `NaN` 时 `Number.isFinite(at) && at<cutoff` 为 false → **脏/缺失 occurredAt 的素材可绕过 14 天时效**进模型。 | 中 | contract 层在默认链路"有契约无执行"，是"三源无标签"同款的第二处空转。 |
| T-07 | `server/tck/sources/index.mjs:56` vs `:61-78` | `source.enabled(env)` 调用在 try **之外**：任一源 enabled 抛错会中断整轮采集（抛到 generate → 503 source_failed），违背"单源失败只记 sourceRuns 不拖垮整体"的模块契约。 | 低 | 现有 7 源 enabled 都是纯比较，暂不触发。 |
| T-08 | `server/tck/sources/calendar.mjs:36` | 排序 `Date.parse(b.startAt ?? 0) - Date.parse(a.startAt ?? 0)`：缺 startAt 时 `Date.parse(0)`→NaN，比较器返回 NaN（按 0 处理），排序不稳定；text 里时间直接用原始串（未本地化）。 | 低 | 当前 calendar 源默认关。 |
| T-09 | `server/tck/gate.mjs:205-210` + `runtime/elementGuard.mjs:82-93` + `server/tck/host/host.mjs:141` | 安全闸门整体是"静态禁表 + 元素工厂 + DOM 兜底"三道，**残余面只剩运行时预算**：无循环/递归/渲染耗时上限，模型生成的死循环卡会永久占住主线程（mount 无 timeout）；DOM 兜底是 MutationObserver 微任务级清理，对"已插入的 script"存在执行时序竞态（元素工厂已挡 type='script'，仅防伪造 React 元素这条最后路径）。 | 中低 | 属残余风险而非已知 BYPASS；`watchShadow` 只清属性/标签，不清事件回调。 |
| T-10 | `server/tck/host/host.mjs:76` | `expectHash` 校验是**前缀比较**：`integrity['widget.mjs'].sha384.slice(0, expectHash.length) !== expectHash`。调用方传短 hash 即弱化寻址校验（服务端 store.get 仍按全 hash 查，故实际风险低）。 | 低 | 建议要求 `expectHash.length===64`。 |
| T-11 | `server/tck/runtime/elementGuard.mjs:26-36` + 卡片导入链 | `checkElement` 对**字符串型** on* 属性拦截；运行时键闸对 `$$typeof/__html` 拦截；推断无法直接伪造元素。此处未发现可执行 BYPASS 证据（列为"未发现"而非"安全"）。 | 低 | 见 §5 未覆盖。 |
| T-12 | `server/tck/store/index.mjs:74-126,146,455-465` | 每次 `save` 在 index.json 文件锁内写 5MB zip（`writeFileSync`），索引 JSON 含 records/runs/pins/visits/dormant，`readIndex` 每请求全量 parse → 卡量/运行留痕多后读写放大；`get` 也无 hash→文件存在性缓存。 | 中低 | 当前单 owner 量小；灰度多人后是吞吐点。 |
| T-13 | `server/tck/store/index.mjs:168-174` | `latest` 取"插入序最新一条带 batchId"的记录做批次过滤，但 `hidden` 列表**跨批次**返回全部隐藏卡（含不在当前批次的）→ "已隐藏 N 张"计数与恢复目标可能来自旧批，恢复时又强行并入最新批（L196-203），语义漂移。 | 低 | 前端只按数量展示，暂不致错。 |
| T-14 | `server/tck/store/index.mjs:264-269,278-292` | pin 以 `theme||title` 去重（**仅标题**）：两个不同主题同名只能常驻一个且第二次静默返回 ok（不报 409）；`title` 可为空串 → 空标题常驻 chip。 | 低 | UI 可见。 |
| T-15 | `server/tomorrow/application/tckCards.js:153-165` + `:288` | `settleResolvedCards` 把"任务不存在"也当 closed → **用户删除任务后，今天的卡显示"已办 ✓"**（谎报完成，与 done 不可区分）。另 `classifyFacts` 在 L288 先跑一次（无 exclude/taskSignals）判冷启动、L306 再跑一次（带回避）：两次口径不同，边界下第一遍判"有素材"、第二遍为空 → 走 `tck.no_topic` 422（而非 cold-start/no_facts 语义），且无谓双算。 | 中低 | 前端"已办"来自 `data.resolved`（today-tck.js L281-293）。 |
| T-16 | `server/tomorrow/application/tckCards.js:247-254` | `merged.by='model'` 在模型标签完全被规则轴覆盖时仍写 model（by 语义"模型参与过"），与 labelFacts 注释"只透四轴/不改语义"有口径差；不影响功能但影响审计统计。 | 低 | — |

**已验证健壮的部分（非问题，供对照）**：bundler 固定时间戳 ZIP（`zip.mjs:16-41` 同内容同字节）；gate 对计算键/成员/字符串/标签/动作白名单是"静态审查产物直接打包"（`gate.mjs:227`、`bundler.mjs:66-71`），审查对象=上线代码；store save/feedback/seen/pin 全走 `withFileLock`+原子写；today 读取有任务结算与 503 fail-closed；host `supported()` 与 `verifyBundle` fail-closed。

### 1.2 TCK 前端 `public/tck/today-tck.js`

| # | 位置 | 问题 | 严重度 | 证据 / 影响 |
|---|---|---|---|---|
| F-01 | `:434-441` | **自动生成"先占位后请求"**：`localStorage.setItem(key)` 在请求前同步写入；若请求 409（预生成正在跑）/网络失败/500，键仍保留 → 该浏览器当天该批次**永不自动重试**（只能手动点刷新）。 | 中 | 与"每浏览器每批最多一次"防循环意图一致，但失败也占位，晚批可能整天没有。 |
| F-02 | `:99-114,446-458,547-559` | 刷新/反馈重渲染走 `clearContainer` 直接摘 DOM，**不调用 handle.unmount**：`mountedThemes` 每次渲染追加 setTheme 闭包（L457）、宿主 React root/`MutationObserver`（host L140-141）不释放 → 每刷新一次泄漏一组 root/observer，长时间使用累积。 | 中低 | 单页多刷新后内存/监听增长；不影响正确性（stale 代次守卫已挡住重复 DOM，L467-474）。 |
| F-03 | `:116-126,189-194` | 手动"刷新"实际是"手动生成"：409（正在生成）时无任何 toast/提示，按钮看起来点不动；423/429 才有提示。 | 低 | UX。 |
| F-04 | `:129-141` | `feedbackThen` 只处理 200 与 409；403/404/503/网络失败**静默丢弃**（不 toast 不刷新）→ 卡片可能已被服务端隐藏但前端仍显示。 | 低 | — |
| F-05 | `:491-495` | 生成 200 后重新拉清单失败 → `container.hidden=true` 整区收起，即使原来的卡仍可用（"刷新失败把已有内容藏了"）。 | 低 | — |
| F-06 | `:372-386` | `fetchTaskPhases` 失败返回 null → ⑩"还要吗"文案静默降级为"不想看/已处理"；反之 tasks 接口 50 条上限（`app/api/tomorrow/tasks/route.js:11`）之外的卡无 phase。 | 低 | 已由 `projectTask` 附带 salience（taskProjection L39）保证数据存在。 |
| F-07 | `:411-430` | 曝光只在 15s 观察窗内 ≥50% 可见才上报；卡晚进入视野（滚动慢/手机延迟）不记 seen → `engagement` 暂停判据（store L236-249）依赖 seen，可能永不触发暂停。 | 低 | 设计取舍，注释已写。 |

### 1.3 QA 卡（askCardV2 / askStore / asks / qa-card.js / 路由）

| # | 位置 | 问题 | 严重度 | 证据 / 影响 |
|---|---|---|---|---|
| Q-01 | `server/tomorrow/application/asks.js:19-22` + `askStore.js:110-112` + `contracts/askCardV2.js:205` | `recordAsk` 对**已是 v2** 的入参直接 `{ok:true, ask:input}`，**跳过 normalizeAskInput 深校验**；askStore 只校验 version/questions 长度。若上游（聊天模型/工具）给来缺 `options` 的 select 题，可落库；之后 `validateAskAnswers` 在 `new Set(q.options.map(...))` 处 **TypeError → 500**（answers 路径）。 | 中低 | 生产入口 `application/chat.js:55` 传的是 `{asks}`（旧形状会深校验），风险来自 `lib/tools.js`/未来模型直出 v2。 |
| Q-02 | `app/api/tomorrow/asks/[askId]/answer/route.js:23` | `context.params.askId` **未 await**（Next 15.5 仍兼容同步取属性，但 dev 有告警；`__NEXT_CACHE_COMPONENTS` 或 Next 16 下将拿到 undefined → 全部 400）。同一仓库 tasks 路由已用 `await params`（`tasks/[taskId]/route.js:10,20,40`），此处是遗漏。 | 中低（现在是低） | 证据：next 15.5.10 `makeDynamicallyTrackedParamsWithDevWarnings` 不定义属性，仅日志告警；生产 `makeUntrackedExoticParams` 才兼容。 |
| Q-03 | `public/qa/qa-card.js:390-392` | 刷新恢复**只处理第一条 pending**，且 `known`（DOM 是否已有该 askId）一旦命中就 `return` → 同会话第 2 条及以后 pending 永远不恢复；`statusOf` 对未渲染卡片是 no-op。 | 中低 | 多 pending 时丢卡。 |
| Q-04 | `public/qa/qa-card.js:149-169,190-204` | 提交竞态/失败恢复：按钮无 in-flight 禁用，双击可两次 `requestSubmit`；`pending` 在 POST 前被清空，结构化回传失败后**无重试入口**且卡片未标只读（只提示"结构化记录失败"）；20s 兜底可在发送实际失败后仍以 `messageId:null` 记录答案。 | 中低 | 真机弱网可见。 |
| Q-05 | `public/qa/qa-card.js:206-213` | `skipAsk` 无 in-flight 禁用/无关态判断：QA_CARD_V2 关时 404 只 console.warn，卡片仍可点"跳过"。 | 低 | — |
| Q-06 | `server/tomorrow/askStore.js:147-151` | 过期 pending（读时 expired）被"跳过"时：`effective.status!=='pending'` 且同内容/同 skipped 比对不命中 → 返回 **409 already_answered**，语义是"已处理过"，与"从未回答、只是过期"不符。 | 低 | 前端只打 console。 |
| Q-07 | `server/tomorrow/askStore.js:171-175` | `recentResolved` 内部用 `this.list`：一旦调用方解构（`const {recentResolved}=store`）就 TypeError；当前 `chat/context.js:128` 是方法调用未爆，契约脆弱。 | 低 | — |
| Q-08 | `server/tomorrow/askStore.js:123-127,178-186` | 每 actor 上限 200 条按 createdAt 清最旧；`list` 默认只返回 20 → 同会话 >20 条 pending 时旧 pending 不可见（恢复/答案入口都没了）。 | 低 | — |
| Q-09 | `app/api/tomorrow/asks/route.js:23-28` | 列表 `throw new Error` 依赖 readForOwner 的 503 映射（现状可用）；`conversationId` 只做非空校验，未校验 `validMessageKey` 格式，与 askStore/聊天的会话 id 口径不一致（可能产生查不到的会话查询）。 | 低 | — |

### 1.4 任务页三操作 + salience（taskDisposition / tasks / taskSalience / 路由 / UI）

| # | 位置 | 问题 | 严重度 | 证据 / 影响 |
|---|---|---|---|---|
| D-01 | `server/tomorrow/application/tasks.js:38-63` + `server/store/sqlite.js:697-711` | "改时间走版本 CAS、绝不盲写"**名不副实**：`dueAt` 更新**不推进 version**（sqlite L704-710 明确只有 name/description 内容变化才 version+1），客户端传的 `expectedVersion` 永远等于当前版本 → **两个并发改时间都会成功（后写覆盖先写），且没有 409 可能**。注释与实现冲突。 | 中 | UI `remoteTaskReschedule` 依赖 409 提示"别处变过"（tomorrow.html:12319-12321），实际永不触发。 |
| D-02 | `server/tomorrow/taskDisposition.js:29-41` | `applyDisposition` 是"读-判-写"**无 CAS**：与 worker `finishRun/reap` 并发时，cancel 的 `status='canceled'` 可覆盖刚写成的 `succeeded`（执行结果仍在 result_json 但状态轴被改）；cancel 还能把 `running` 任务的 lease 遗留下来（reaper 只扫 running，见 sqlite L601-622）→ 行残留、worker 收尾全部失配。注释称"两轴互不覆盖"，而 cancel 是唯一跨轴动作（L5-7），没有并发保护。 | 中 | 单用户概率低，但"取消后任务详情显示取消、结果消失"是用户可见的错。 |
| D-03 | `server/tomorrow/application/tasks.js:67-73` | 删除：无 expectedVersion、无处置状态校验（done/cancelled 也能删）、不级联。关键副作用：被删任务的今天卡会被 `settleResolvedCards` 判为 closed 显示"已办 ✓"（见 T-15），**删除≠办完却显示办完**。 | 中低 | — |
| D-04 | `server/tomorrow/taskProjection.js:45-49` vs `application/tckCards.js:59-62` | 号称"同一口径 taskSalience"，但任务页投影**不传 dismissals/lastDismissedAt**（今天卡/对话传），同一任务在任务页可能是 overdue、在卡上已被 3 次 dismiss 判成 confirm → 分组/短标不一致；今天卡"不要了/办了"文案（⑩）在任务页不体现。 | 中 | 这也是"salience 全链一致"承诺的实际缺口。 |
| D-05 | `app/api/tomorrow/tasks/[taskId]/route.js:27-33` | reschedule 分支无 try/catch：changeTaskDueAt 内部若存储抛错（`store.tasks.update` 抛 TypeError 等）→ 框架 500 非 JSON，与全站错误信封不一致。 | 低 | — |
| D-06 | `app/api/tomorrow/tasks/[taskId]/route.js:39-44` | DELETE 无 DELETE 语义校验（body 不读、无 mode/确认参数）；`deleteTask` 返回 500 当 `r.removed=false`，但 owner 校验已先 get 过，基本不会走到。 | 低 | — |
| D-07 | `public/tomorrow.html:4569-4588,12302-12325` | 快捷操作：`reschedule/remove` 不进 disabled 流程（只有 `remoteTaskAct` 有），连点"删除/改时间"可发多次请求；`later/cancel` 无二次确认，cancel 不可恢复（文案仅 toast）。 | 低 | — |

### 1.5 记忆红点

| # | 位置 | 问题 | 严重度 | 证据 / 影响 |
|---|---|---|---|---|
| M-02 | `public/tomorrow.html:12397` | `refreshMemTabBadge` 读失败时 `n=0` → `paintMemTabBadge(0)` **把已显示的红点清掉**；注释"0/读失败隐藏，不误清零"与实现相反（revision 守卫只保护成功回包顺序）。 | 中低 | 一次网络抖动红点消失，直到下次事件。 |
| M-03 | `public/tomorrow.html:11963-11984` | 回复后兜底轮询只在 `requestMode==='real'` 分支；规则/演示回复不会补基线 → 演示会话下红点更不更新。 | 低 | — |
| M-04 | `public/tomorrow.html:12397` | 计数源 `GET /api/tomorrow/extract?limit=100` = `listPending` 长度；`>99` 显示 99+，但 33 条堆积的真实上限是 `CAP_PER_ACTOR`（extractStore），红点数字与"清空候选"进度不同源（计数=候选数，非未读数）。 | 低 | 口径问题。 |

> **更正（初审疑点排除）**：原先怀疑"红点首屏不刷"**不成立**。`mountAll()` 在页面顶层直接调用（`tomorrow.html:13047`），其内部 `dispatchEvent(tomorrow:memory-candidates-changed)`（`:13023`）会触发先前注册的 listener（`:12431`）→ `refreshMemTabBadge()` 在页面加载时就会拉取并画红点。剩余真实问题仅 M-02（读失败清零）、M-03（演示回复不补基线）、M-04（计数口径）。

### 1.6 端点上限（parseJsonObject 覆盖与绕过）

盘点（只读统计，`app/api/**/route.js`）：**55 个含写方法（POST/PATCH/PUT/DELETE）的路由文件 import 了 parseJsonObject**；13 处 `{optional:true}`；3 处自定义 `maxBytes:64KB`（admin 三个路由）；3 个 memory 路由文件出现裸 `.clone().json()/.text()`；10 个写路由不读 body（session/login/logout/tick 等，确认无裸读）。任务里"15 处"未能在代码/测试中定位到对应注释或常量（注释写的是"47 个写端点"），下面按实测覆盖报问题。

| # | 位置 | 问题 | 严重度 | 证据 / 影响 |
|---|---|---|---|---|
| E-01 | `app/api/tomorrow/memory/route.js:32-42`（对照 `server/tomorrow/memoryHttp.js:18`） | **1MiB 上限被绕过**：POST 在 `parseJsonObject` 之前先 `r.clone().text()`（L33）读全量做动力学事件、再 `r.clone().json()`（L41）读全量取 turn，两个 clone 都是**无上限全量缓冲**；之后 `memoryRequest → parseJsonObject` 才做 1MiB 计数（已晚）。认证用户发超大 body 可先打爆内存两次。parseJsonObject 注释"47 个写端点一次性受保护"对这条不成立。 | **高** | 需 authn（内测已开 `TOMORROW_AUTHN_ENABLED=1`）；`r.clone()` 不共享流限额。 |
| E-02 | `server/tomorrow/parseJsonObject.js:24` | 注释计数（47）与现状（55 写路由/13 optional/3 maxBytes）漂移；本轮未见"新增写端点必须用 parseJsonObject"的静态守卫（若有请指出位置）。 | 低 | 审计口径风险。 |
| E-03 | `server/tomorrow/parseJsonObject.js:29` | 413 复用 `ERROR_CODE.INVALID_INPUT`（没有独立 too_large 码），前端 `apiErr` 可能显示"输入非法"而非"太大"。 | 低 | — |
| E-04 | `server/tomorrow/parseJsonObject.js:32-51` | 超限后仅 `reader.cancel()` 再 413；content-length 预检只挡声明值，流式超限路径没问题；但测试替身分支（L56-58）走 `request.json()` 无字节上限——仅测试注入，生产 Request 有 body 不会走。 | 低 | — |

### 1.7 前端 `tomorrow.html` 新增段（任务页/salience/记忆/QA 挂载）

| # | 位置 | 问题 | 严重度 | 证据 / 影响 |
|---|---|---|---|---|
| H-01 | `public/tomorrow.html:4642-4655` | salience 分组：`closed`（taskSalience 对已完成返回 phase='closed'）不在 `TASK_GROUP_OF` → 走 `fold`；已完成/取消卡靠 `task.disp.key !== 'muted'` 进折叠组（L4662），符合注释"不删"，但"完成"与"取消"同组且无完成时间排序依据。 | 低 | — |
| H-02 | `public/tomorrow.html:12649,12677` | TTS 失败只 toast 一次（`ttsWarned` 全局一次性，之后的失败全部静默）——旧 B6 原样。 | 低 | 语音 B 清单见 §2.5。 |
| H-03 | `public/tomorrow.html:12306` | 处置成功文案统一"已取消任务"，但服务端 cancel 是终态、restore 才回 pending；用户点"取消"后没有撤销入口（只有任务仍在折叠组里，可"删"）。 | 低 | — |
| H-04 | `public/tomorrow.html:12319-12325` | 改时间 UI 依赖 409 → 实际永不 409（D-01），"已刷新任务请再试"分支是死代码。 | 低 | 与 D-01 同一根。 |

---

## 2. ② 全域关联链断点（采集→判断→分类→生成→存储→管理→呈现）

### 2.1 七环现状

| 环 | 现状 | 判定 | 关键证据 |
|---|---|---|---|
| ① 采集 | 三源直读（conversation/memory/task）+ QA 源（QA_CARD_V2=1 已开）在跑；新增三源（calendar/relations/voiceNotes）默认关且运行未开；`runCollectTypes` 生产调用 0、COLLECT_TYPES 默认 0；契约校验层在默认链路空转（T-06）。 | **半通（入库腿断）** | `sources/index.mjs:22-49`；live `C:\todaycap\view-data\tck\index.json:144-165,255-276` sourceRuns 仅 conversation/memory/task/ask；`collect/index.js:75-85`；`h5Sources.js:29` |
| ② 判断 | decide/judge4/feed 过滤/禁忌硬闸已接；TCK 选题的输入硬闸（feed/禁忌/反馈/疲劳）在 `cardTopics.gateInputs`；但 **live 三次生成全走规则兜底**（见 C-07），判断结果没有喂进模型选题。 | **通（但 live 模型选题未生效）** | `cardTopics.js:46-55,163-187`；`view-data/tck/index.json:117-278` |
| ③ 分类 | 规则标签（domain/kind/intent/urgency）在 `classifyFacts` 已挂；模型标签口 labelFacts 已接线但默认关；**只有 domain/urgency 两轴被 prompt 消费**（`labelTag`），kind/intent 无生产消费者；classifyItem/routeClassification 仍 0 生产调用。 | **半通（四轴只消费 2 轴；G2 模块仍孤岛）** | `contract.mjs:57-70`；`tckCards.js:49-115,238-255`；`cardTopics.js:93-96,106,122`；grep `classifyItem` 仅 tests/evals |
| ④ 生成 | 全链在；闸门/打包/改写/模板兜底齐；软截止 60s；但 label 阶段在 deadline 前（T-03）、live 模型 bad_json（C-07）。 | **通（质量/时延风险）** | `generate/tckCard.js`、`bundler.mjs`、`view-data/tck/index.json:117-278` |
| ⑤ 存储 | store=index.json+内容寻址包，锁/幂等/上限/保留期齐；两处一致性地雷（T-01/T-02）。 | **通（有两处一致性缺陷）** | `store/index.mjs:66-126,153-175` |
| ⑥ 管理 | 卡反馈（dismiss/done/useful/restore/opened/pin）→ recentFeedback/avoid/taskSignals → 选题回避 + 任务显著度；"已处理"→任务完成同步（cardTaskSync）。任务页 cancel/delete/reschedule 有缺陷（D-01~D-03）。 | **通（任务操作有洞）** | `store/index.mjs:178-214,319-328`；`cardTaskSync.js:11-24`；`tckCards.js:177-218` |
| ⑦ 呈现 | today-tck.js 挂载/反馈/已隐藏/已办/早晚批/暂停行/pin 全在；无卸载/失败重试缺陷见 F-02/F-01。 | **通（前端资源与失败态问题）** | `public/tck/today-tck.js`；`app/api/tomorrow/tck/today/route.js:15-43` |

### 2.2 历史"4 空转"逐条现状

| # | 诊断点 | 现状（2026-12-06 16:00） | 判定 | 证据 |
|---|---|---|---|---|
| 1 | labelProducer | 代码已接两路（generate route L39；pregenerate L276-284→tckPregen L65→tckCards L307）；**`LABEL_PRODUCER_ENABLED` 在 repo/demo/.env.example/start-all/watchdog 均无声明**，env-registry 默认 `"0"` → 运行态零模型调用；开闸即遇 T-03 时延风险。 | **已插电·未开闸**（结构已修，功能未验） | `generate/route.js:37-39`；`pregenerate.mjs:34,282-284`；`application/tckPregen.js:63-65`；`docs/env-registry.json` LABEL_PRODUCER_ENABLED default "0"；T-03 |
| 2 | 三源无标签 | 规则标签已挂+被消费（2 轴）；三新增源本身默认关。 | **部分修（2/4 轴消费）** | `tckCards.js:90-94`；`cardTopics.js:93-96`；C-03 |
| 3 | 语音 ASR/TTS | ASR HTTP 通（历史证据）；**TTS 仍 502**；WS 全双工仍不可用；本轮未修代码（voiceProviders mtime 12-05）。 | **半通未变** | `voiceProviders.js:47-94`；历史 xv-final 实测 502；B1 |
| 4 | 回馈验证 | 机制通、live 有 TCK 反馈数据（3 条 dismiss，见 C-06），但无 useful/done、无真机反馈验证/holdout 新证据；`JUDGE_IMPORTANCE_V2` 仍 false。 | **半通（数据仅单类）** | `view-data/tck/index.json:43-46,66-69,89-92`；`view-out.log:1`（JUDGE_IMPORTANCE_V2:false） |

### 2.3 历史"7 不通"逐条现状

| # | 项 | 状态 | 证据 |
|---|---|---|---|
| 1 | 采集入库腿断（runCollectTypes 零生产调用，COLLECT_TYPES 默认 0） | **未做**（7 项中唯一原样未动） | `collect/index.js:75-85`；`h5Sources.js:29`；grep 生产调用 0（仅 audit-p1a/p1c/collect.test） |
| 2 | 分类无生产消费（classifyItem/routeClassification 孤岛） | **未修（换路满足需求）**：标签需求由 ruleLabels+labelFacts 承担，但四轴路由仍孤岛、且新路只消费 2 轴 | `judge/classify/index.js:17,43-46`；grep；`cardTopics.js:93-96` |
| 3 | labelProducer 空转 | **已做（代码层）**，开关未开 | 见 2.2-1 |
| 4 | 三源无标签 | **已做（规则层）**，模型层未开 | 见 2.2-2 |
| 5 | 语音半通 | **未做**：B1 未修 / B2 文件修复但运行进程未加载 / B3 已修 / B4–B7 未修 | 见 §3 |
| 6 | 回馈未验证 | **在途**：机制全通、live 仅 dismiss 类数据 | C-06 |
| 7 | p5 隔离门禁红 | 本轮未复跑（只读纪律），引用历史"已绿"结论；**未在本轮验证** | xv-final 全域 §② 第 7 项 |

### 2.4 三源默认关状态（本轮实测）

- 代码默认关：`sources/index.mjs:22-25,41-49`（EXTRA 需 `TCK_SOURCE_<NAME>===1` 才进 `sourcesFor`；`calendar.mjs:28`、`relations.mjs:38`、`voiceNotes.mjs:21` 的 enabled 同样判断）；`docs/env-registry.json` patterns `TCK_SOURCE_` default "0"（但描述只列连接器 ID，未列 CALENDAR/RELATIONS/VOICENOTES 三个名字 → 文档缺口）。
- 运行时未开：live 生成的 3 次运行 `sourceRuns` 只有 conversation/memory/task/ask（`view-data/tck/index.json:144-165,193-214,255-276`），没有任何 extra 源条目。
- 开关只能改 env + 重启（无 UI/API/开关矩阵入口）→ 灰度不可运行时切换。

### 2.5 语音 B1–B7 现状（本轮代码/进程/文件证据；未重放 ASR/TTS 请求）

| # | 历史项 | 现状 | 严重度 | 证据 |
|---|---|---|---|---|
| B1 | VOLC TTS 凭证 mismatch → TTS 502 | **未修**。`voiceProviders.js:47-62` 仍是 `X-Api-App-Id/X-Api-Access-Key/X-Api-Resource-Id` + `seed-tts-2.0`；文件 mtime 12-05 未动；本轮未调 TTS（避免打扰运行实例）。历史 12-06 09:43 实测仍 502。 | 高 | `voiceProviders.js:47-62`；历史 xv-final §③B1 |
| B2 | 桥 MAIN_API 指向死端口 3701 | **文件层已修、运行态未确认**：repo 桥默认已改 3803（`scripts/voice-bridge/server.mjs:52`）；demo `.env.local:34` 已写 `VOICE_MAIN_API=http://127.0.0.1:3803`。但运行中的桥是 **12-03 旧副本**（`D:\...\voice-bridge\server.mjs:41` 默认 3701），该进程 10:27:32 启动，而 demo env 文件 mtime 为 **10:31:01（晚于启动）** —— 无法证明该键在启动时已被读取；**未重启 8091 前，运行态很可能仍是 3701**，需重启后实测 WS 会话。 | 中高 | 桥 PID 16820 CreationDate 10:27:32；demo env mtime 10:31:01；旧桥 L33 loadEnv/L41 默认值 |
| B3 | authn Origin 三处漂移 | **已修（文件层）**：`C:\todaycap\beta-watch\watch3803.ps1:105-114` 已改 cpolar 公网 origin，不再硬编码 LAN；demo `.env.local:38` 有 `TOMORROW_AUTHN_SESSION_CHECK_BASE=127.0.0.1:3803`。运行时 3803 进程是 14:10 手工启动（非 watchdog），其 Origin 来源未留痕（见 C-01）。 | 低 | watch3803.ps1:105-114；demo env:38 |
| B4 | BUILD_SHA=unknown | **未修**：`view-out.log:1` `version:"unknown"`；部署目录非 git 仓，release.cjs git fallback 失败 → unknown。 | 低 | `app/api/health/release.cjs:36-46`；view-out.log:1 |
| B5 | 桥健康只测端口 | **未修**：`C:\todaycap\start-all.ps1:62,78` 仍 `PortOpen 8091` 判定，不验 `/healthz`/供应商；watchdog 只探 3803 `/api/health`（`beta-watch/status.json:12`）。 | 低 | start-all.ps1:62,78 |
| B6 | TTS 失败一次性 toast | **未修**：`tomorrow.html:12649,12677` `ttsWarned` 仍一次性。 | 低 | 同左 |
| B7 | 桥代码漂移未回仓 | **未修**：repo 桥已更新到 22373B（mtime 13:56），运行副本仍是 12-03 的 21241B；两者差异本轮未逐行比对，运行中的是旧代码。 | 信息/中低 | 两文件 size/hash/mtime；repo 桥已含 `VOICE_MAIN_API=3803` 新默认 |
| ASR | — | 本轮未重放真实 PCM（沿用 12-06 历史"ASR 通"证据），未验证现状不回退。 | — | 未覆盖声明 §5 |

### 2.6 本轮新增关联链发现

| # | 发现 | 严重度 | 证据 |
|---|---|---|---|
| C-01 | **运行态开关没有可复现的文件来源**：release flags 显示 `MANAGE_BYPASS:true`（view-out.log:1），guardian 日志显示早晚简报/TCK 预生成/租约回收/例程驱动全部启用（view-out.log:5-9）→ 运行进程 `MANAGE_BYPASS=1`、`TCK_CARD=1`、`TCK_PREGEN=1`、`QA_CARD_V2=1`（`/api/tomorrow/asks` 返回 401 而非 404 亦证明 QA 开关开）。但：repo `.env.local:32-34` 只有 TCK_CARD/TCK_PREGEN/QA=1 且 `MANAGE_BYPASS=0`（L36）；demo `.env.local` 无 TCK/MANAGE 任何键；`start-all.ps1` 不注入这些键；watchdog 的 restart-env.resolved.json 也未含。**当前 ON 态无法被任何启动脚本/配置文件复现**——watchdog 或 start-all 重启后 TCK/QA 会回 404、预生成停摆（重演 xv-final N1）。 | 中高 | view-out.log:1,5-9；repo .env.local:32-34,36；demo .env.local（全文无 TCK/MANAGE）；beta-watch/restart-env.resolved.json；watch3803.ps1 requiredEnvKeys 无 TCK；start-all.ps1 全文 |
| C-02 | labelFacts 已插电未开闸（同 2.2-1）；开闸后 T-03 的时延/超时是确定的，不是概率问题。 | 中高 | 同上 |
| C-03 | 四轴只消费 2 轴：`labelTag` 只映射 domain+urgency（cardTopics.js:93-96）；`kind/intent` 在生成/判断/呈现链没有任何生产消费者（grep 仅测试/评估）。所以"分类四轴消费"实际只完成一半，且模型标签的口径价值被压缩。 | 中 | cardTopics.js:93-96,106,122；grep labels 消费 |
| C-04 | 三源（calendar/relations/voiceNotes）**默认关 + 运行未开 + 无运行时开关入口**；env-registry 的 `TCK_SOURCE_` 描述只列连接器，不列这三个名字（运维按 registry 开不出来）。 | 中 | sources/index.mjs；index.json sourceRuns；env-registry patterns |
| C-05 | 采集入库腿 G1 仍 0 生产调用（7 不通里唯一未动项）；`COLLECT_TYPES` 默认 "0" 且 status 路由把 enabled:false 当空对象 → 页面永远 0 计数，无法区分"没开"与"真的 0 条"（历史遗留，本轮未修）。 | 中 | collect/index.js:75-85；h5Sources.js:29；status 路由 |
| C-06 | 回馈验证：live 有 3 条 TCK dismiss 反馈（`view-data/tck/index.json:43-46,66-69,89-92`）且已被 `recentFeedback → avoid → gateInputs/taskSignals` 消费，反馈链"机制通数据少"；无 useful/done、无 holdout/真机验证。 | 中低 | store/index.mjs:319-328；tckCards.js:183-199；index.json 同上 |
| C-07 | **live 生成质量告警**：view-data 三次生成（11:16/11:39/14:07）均 `topicBasis:"rule"`、`model:"model_bad_json"`；14:07 批次 3 张卡为 2 张 `basis:"model"` + 1 张 `basis:"template"`，模板卡 errors `factcheck:45、50、500、400`/`factcheck:60、70、500` → **AI 选题在 live 连续失败（选题退回规则），写卡部分靠模型、1 张靠模板兜底**（用户能拿到卡，但"AI 选题"承诺未兑现）。可能原因：`DEEPSEEK_THINKING=1` 与 json 输出组合、maxTokens 800 截断、或模型端口返回非 JSON；本轮未调模型验证（只读）。 | 中 | `view-data/tck/index.json:126,175,224,226-244`；env DEEPSEEK_THINKING=1 |
| C-08 | QA 卡链路 live 数据：asks.json 有 2 条（1 answered 带 messageId/3 题答案，1 pending 14:22 创建）；候选队列 extract-pending.json 有大量 pending（含多 owner 测试数据）→ 问答/记忆候选链路有真实数据，不是空表。 | （正面证据） | `C:\todaycap\view-data\asks.json`、`extract-pending.json` |

---

## 3. 问题汇总（按严重度，计数与 §1/§2 编号一一对应）

**高（2）**：E-01（memory POST 先 clone 全量预读，绕过 1MiB 上限，认证后可加倍打爆内存）、B1（VOLC TTS 凭证/TTS 502 未修，语音 TTS 链不可用）。

**中高（4）**：T-03（标签模型口无 deadline/signal、串行 20 条且在生成 deadline 之前，开闸即超时）、C-01（运行态 TCK_CARD/TCK_PREGEN/QA_CARD_V2/MANAGE_BYPASS 无任何文件来源，watchdog/start-all 重启即回退）、C-02（labelFacts 未开闸，且开闸即撞 T-03）、B2（8091 运行 12-03 旧桥且 env 文件 mtime 晚于启动，运行态 MAIN_API 未确认已切 3803，需重启复测）。

**中（12）**：T-01（hash 只覆盖 widget.mjs → 跨天同内容 manifest/CSS 陈旧）、T-02（dedupe 保留旧 feedback → 生成"成功"但列表隐藏）、T-04（预生成整点窗口无补跑、单人无超时）、T-06（采集契约校验/去重/过期在默认链路空转，脏 occurredAt 可绕过 14 天）、F-01（自动生成 localStorage 先占位，失败后当天不重试）、D-01（reschedule CAS 空转，dueAt 不推进 version）、D-02（cancel 无 CAS，可覆盖 worker 结果/遗留 lease）、D-04（任务页 salience 缺 dismissals，与今天卡口径不一致）、C-03（四轴只消费 domain/urgency，kind/intent 无生产消费者）、C-04（三源默认关+运行未开+无运行时开关入口）、C-05（runCollectTypes 生产调用 0，采集入库腿未修）、C-07（live 三次生成全 model_bad_json、AI 选题退回规则、1 张模板兜底）。

**中低（13）**：T-05（pregen 死参/legacy save 缺 batchId）、T-09（TCK 卡无执行预算，死循环可卡页面；DOM 兜底有时序竞态）、T-12（5MB zip 在 index 锁内写、索引全量 parse）、T-15（删任务显示"已办"；classifyFacts 双跑导致全回避时 422 而非 starter）、F-02（重渲染不 unmount，泄漏 React root/observer）、Q-01（v2 入参绕过深校验，缺 options 时答案 500）、Q-02（answer route 未 await params，Next16/CacheComponents 下全 400）、Q-03（刷新恢复只认第一条 pending）、Q-04（提交双击竞态/失败无重试/20s 兜底可错记）、D-03（删除无版本无处置校验、不级联）、M-02（红点读失败清零，与注释相反）、C-06（回馈只有 dismiss 单类数据，无 holdout/真机验证）、B7（桥代码 repo 22373B vs 运行 21241B 漂移未回仓）。

**低（33）**：T-07、T-08、T-10、T-11、T-13、T-14、T-16（7）；F-03、F-04、F-05、F-06、F-07（5）；Q-05、Q-06、Q-07、Q-08、Q-09（5）；D-05、D-06、D-07（3）；M-03、M-04（2）；E-02、E-03、E-04（3）；H-01、H-02、H-03、H-04（4）；B3、B4、B5、B6（4）。合计 33。

> 计数校验：2+4+12+13+33 = **64**。B1 同时出现在 §2.5（语音清单）与本节"高"，只计一次；B3–B6 仅在 §2.5 与本节"低"各列一次；M-01（"红点首屏不刷"）经复核排除，不计入。

---

## 4. 只读证据快照

| 项 | 值 |
|---|---|
| repo HEAD | `f05c430d104ba8c1a37d67034509afea048eab1a`（审计开始/结束一致，`git status --porcelain`=0） |
| 运行进程 | PID 42364 `D:\node.exe D:\chatgpt today验证路径\demo-acceptance\server-3803.js`，CreationDate 2026-12-06 14:10:04 |
| 运行数据 | `C:\todaycap\view-data`（`app.sqlite-shm` mtime 14:10；tck/index.json mtime 09:39） |
| 语音桥 | PID 16820，`D:\chatgpt today验证路径\voice-bridge\server.mjs`（21241B，12-03 02:54），10:27:32 启动 |
| 只读探针 | `GET /api/health`→200；`/api/tomorrow/tck/today`、`/asks`、`/collect/status`→401（TCK_CARD/QA_CARD_V2/authn 均开） |
| 审计文件哈希（SHA-256 前 16） | bundler `5FAF0EA3C778A3B5`；gate `42B2E73081589316`；pregenerate `B614D83BD52D415C`；labelFacts `E07E2A00A6AD7CD7`；store/index `C98681AFBC5DCC27`；host `15E1C083C5C606B7`；elementGuard `588908F8F33D8150`；sources/index `59DEEC9C9661A160`；contract `6FFB75F4C01182D5`；calendar `4759BF854866FDA7`；relations `5EA6047B4D390AB6`；voiceNotes `2C45A17FD2687141`；application/tckCards `71D8EC9491F2AD89`；application/tasks `4E9A21D3060BE9AA`；application/asks `E349B8CDB63B29D4`；cardTaskSync `F14203965B774B08`；askStore `C0998A121DAE4620`；askCardV2 `BF8B7FF7CCC939B2`；taskSalience `AB48237B9703ABFF`；taskOpen `358F88455E8EE5AC`；parseJsonObject `20B8FAA7BEB534FB`；cardTopics `6ADA2B4893890961`；labelProducer `2CF17FA4CF79B52E`；voiceProviders `F9842102FEC83F7D`；today-tck `6FF5F5887A029644`；qa-card `EE4B989669862857`；tomorrow.html `1351F48FB22A230C`；tck/generate route `27EC6DC248E5C78F`；tck/today route `E53CC4F8766EA16D`；asks answer route `17E204FE183890F6`；memory route `1F1C9DABE6969E8E` |

---

## 5. 未覆盖 / 局限（如实声明）

1. **未运行任何测试**（p5/单测）——避免与 cc 并行写 `view-data`/repo，且只读纪律。所有"测试在案"引用为文件存在性，非本轮执行结果。
2. **未带会话调业务接口**（无登录会话；只做了开关 401/404 判别与 `/api/health`）；QA 卡、TCK 清单、任务三操作、记忆红点均**未做真机/浏览器实测**，结论来自代码与 live 数据文件。
3. 未调模型：TTS 502、ASR、AI 选题 bad_json 均引用历史/live 留痕，**未本轮复现**（C-07 为数据推断，需真机复核）。
4. 未覆盖：`server/store` 其他域、`judge4/decide`、pushService、authn 安全面、middleware、tomorrow.html 其他 900KB 大部分逻辑（只审新增段与点名文件）。
5. `parseJsonObject 15 处` 在代码/文档中未定位到对应项（注释写 47 个写端点，实测 55 写路由/13 optional/3 maxBytes），本报告按实测口径给出；如指其他清单请以此表复核。
6. 审计后 cc 可能继续改文件（HEAD 与本表哈希为准）；严格只读未碰 master、未推分支、未改部署、未碰 3803 进程。

## 6. 修复优先级建议（只列，不修）

1. **E-01**：memory POST 去掉 clone 预读，先 `parseJsonObject`（或先按 content-length 上限拒绝）再 clone/emit。
2. **C-01**：把运行态实际生效的开关（TCK_CARD/TCK_PREGEN/QA_CARD_V2/MANAGE_BYPASS/BRIEF_JOBS/STORE_DATA_DIR）写进 demo `.env.local` 或 watchdog/start-all 注入清单，并重启一次验证"重启后仍开"。
3. **T-01/T-02**：hash 覆盖整包（manifest+CSS）或 dedupe 时校验 manifest；existing 命中时清 feedback 或拒绝复用。
4. **T-03/T-04**：labelFacts 传入 signal/deadline、并发化或限 5 条；pregen 每人超时 + 失败不占位。
5. **D-01/D-02**：reschedule/cancel 带 expectedVersion（或 dueAt 推进 version）；cancel 对 running 先置终态 + 清 lease。
6. **B2**：重启 8091（或把 MAIN_API 写进桥目录 `.env` 再启动）；B1 换凭证后真机 TTS 复测。
7. **M-02**：红点读失败不要清零（保留上次成功值），仅成功回包覆盖。
