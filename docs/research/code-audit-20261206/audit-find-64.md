# 全链路潜在 bug 审查报告（agent-64）

- 审查对象：`C:\Users\Administrator\Desktop\Today-H5-Prototype`（HEAD 9f82646，2026-12-06）
- 方式：只读代码审查 + 实测复现（未改任何仓库代码）
- 复现脚本：`C:\todaycap\tmp\gate-bypass-test.mjs`（node 直跑，输出见附录 A）
- 风险级别：严重 / 高 / 中 / 低

---

## ① 时区类：机器本地日 vs 业务日

| # | 位置:行号 | 证据 | 风险 |
|---|---|---|---|
| 1.1 | `lib/store.js:76-78`（`todayKey()` 用 `toLocaleDateString('sv-SE')`，无时区参数）；同口径 `lib/scheduler.js:10-29,46`、`lib/cards.js:108,159` | 浏览器/legacy 层按**用户机器本地日**取日键；`instrumentation.js:4-5` 又在服务端启动 `startScheduler()`，正确性完全依赖入口钉死 TZ。非北京时区用户/未钉 TZ 入口 → 日键与业务日错位（去重键 `${todayKey}@${time}` 错天） | 中 |
| 1.2 | `server/tck/store/index.mjs:27-31`（默认 `dayKeyOf` 机器本地日） vs `server/tck/feature.mjs:21`（运行时注入 `businessDayKey` 覆盖）；但 `server/tomorrow/application/ownerPurge.js:97`、`application/admin.js:185` 直接 `createTckBundleStore({dir})` **未覆盖 dayKey** | 配额/保留期/幂等键按机器本地日；与运行时业务日口径不一致（当前两口径相等仅因 TZ 被钉住） | 中 |
| 1.3 | `server/store/wakeStore.js:12-15`、`server/tomorrow/events/identity.js:26-33`（localDayKey）、`application/briefJobs.js:63`、`routines/service.js:45`、`readModels/feed.js:34` 全部机器本地日 | `businessDay.js:1` 注释声明"业务日（唯一口径）"，但 5+ 处仍自算本地日；`TOMORROW_BUSINESS_TZ` 被覆盖时 identityKey 去重、保留期、日状态与业务日偏离 | 中 |
| 1.4 | TZ 钉扎点：`server.js:1`、`server-3803.js:1`、`scripts/start-demo.cjs:2,98`、`Dockerfile:7,35` | 钉扎正确但脆弱：`npm run dev`（package.json:6，next dev）与任何手工 `node scripts/*.mjs` 入口**不钉 TZ**；部署平台若改 CMD/漏 TZ，`server.js:133` 夜间 dayKey、`briefJobs` 窗口等全部错位且无告警 | 低-中 |
| 1.5 | `app/(shell)/today/page.jsx:120`、`public/card-v2-renderer.js:1178`（`toLocaleDateString('zh-CN')`/`toLocaleString` 无时区） | 显示层按用户机器时区渲染日期（业务日=北京时，海外用户日期 ±1 天） | 低 |

已修复确认（不复报）：`businessDay.js` 全文、`tck-routes.test.mjs:39,53,92`（businessDayKey 口径）、commit e04d68a（dayKey 双口径）。

---

## ② 并发类：activeTurns 单进程假设 / 文件锁覆盖

| # | 位置:行号 | 证据 | 风险 |
|---|---|---|---|
| 2.1 | `server/tomorrow/chat/turn.js:7,20-21,42,52`：`activeTurns = new Set()` 模块级，key=`[actor,conversationId]`；release 在 `application/chat.js:100-103` finally（本进程内不泄漏） | **跨进程零去重**：`railway.json:8` numReplicas=1 与内测单实例都依赖此假设；若 3701（server.js）与 3803（server-3803.js）同时跑在**同一数据目录**（9f82646 提交的 B2 桥改口场景），同 actor 并发轮 → 用户消息重复 append、`admission.js` 重复记忆入账、LLM 双倍计费 | 中 |
| 2.2 | `server/tomorrow/ownerRead.js:23-28`：限流器注释自认"单进程内存实现（多实例一致性 UNKNOWN）" | 扩实例后写限流（120/分钟/actor/端点）失效，与 2.1 同假设 | 低-中 |
| 2.3 | 锁覆盖盘点：`withFileLock` 覆盖 memory/messages/conversations/feedback/routines/x9/ask/tck/usage/brake/calendar/persona/profile/push/…（71 处）；**未覆盖**：`lib/store.js`+`lib/scheduler.js:167`（legacy `.data/store.json` load/save 无锁）；`server/store/wakeStore.js:21-27` 自研锁 stale 判定只看 `mtime>10s` 不看 PID（慢写持有者锁被摘 → 双写丢更新）；`server/tomorrow/fileLock.js:80` 默认 `waitMs=0`，多数调用方不传 → 争用即 busy 报错 | 低 |
| 2.4 | `server.js:104-117` 与 `server-3803.js:107-120`：MANAGE_BYPASS=1 时两入口同启 recoverManage/guardian 双进程重复 tick | 幂等靠各域 lastRunDay/claimDue（briefJobs/routines 有锁内幂等），push 靠 pushService 去重；未见跨进程统一互斥，重复推送面未完全排除 | 低-中 |

---

## ③ 错误处理：空 catch / 吞错残留

| # | 位置:行号 | 证据 | 风险 |
|---|---|---|---|
| 3.1 | `server/tomorrow/events/record.js:27,34,36`：`bumpDayState(...) catch(_){}` | 关系/心情/身体状态 day-state 写失败**静默丢失**，次日简报与判断层拿旧值，无任何日志 | 中 |
| 3.2 | `server/tomorrow/application/tckCards.js:114-118,131,139-140,187,209`：素材/禁忌/反馈/常驻/engagement 读取全部 `catch {}` | 任一读取失败 → TCK 卡在数据半缺失下照常生成；**禁忌漏读时卡可能提及禁用话题**（禁忌正确性依赖该读取成功，失败无降级标记） | 中 |
| 3.3 | `server/tomorrow/readModels/feed.js:62,91`：scene/dayState 读失败 `catch {}` 静默 | feed 上下文静默降级，无告警 | 低 |
| 3.4 | `server/tomorrow/chat/context.js:61,71`：关系人名/检索命中读取 `catch(_){}` | 对话上下文静默缺人名与热度排序（回复质量下降不可观测） | 低 |
| 3.5 | `server/store/eventJournal.js:89`：`UPDATE tasks SET event_id ... catch {}` | 任务↔事件关联写失败静默，审计链断链 | 低-中 |
| 3.6 | `server.js:115`：`guardianTickOnce` 的 `.catch(() => {})` 无日志（"tick 失败静默"） | push 调度失败完全不可观测 | 低 |
| 3.7 | 前端：`components/ChatPanel.jsx:212`、`app/(shell)/tasks/page.jsx:87`、`public/authn.js:30,40,143` | 用户操作失败 catch{} 无提示（authn.js 的 localStorage 通知失败可接受） | 低 |
| 3.8 | `server/p5/proposalService.js:51`：`tasks.remove(...) catch(e){}` | p5 清理失败静默 | 低 |

已修复确认（不复报）：h5Sources 的 safeCount（`h5-source-probe-errors.test.mjs:2` 记录缺陷 E13 已修，现 `collect/h5Sources.js:70` 显式抛错并计入 sourceRuns）；reaper 轮询（`server.js:242-262` 异常不打死轮询且记日志）。

---

## ④ 数据一致性：删除-传播链

| # | 位置:行号 | 证据 | 风险 |
|---|---|---|---|
| 4.1 | `server/store/sqlite.js:713-716`：`tasks.remove` 只 `DELETE FROM tasks` | `task_attempts`/`task_events`（013）/`receipts`（008）子表**孤儿残留**；仅账号级 `ownerPurge.js:68-73` 有级联。单任务删除（p5/proposalService 调用）留下无主台账行 | 中 |
| 4.2 | `server/tomorrow/conversationStore.js:162-176`：`remove` 只删 conversations.json 行 | messages.json 中该 conversationId 的消息不删 → 孤儿消息；同 id 重建会话时旧消息复现；`tck/sources/conversation.mjs:66` 只滤 `!archived`，**已删会话的卡素材入口不受影响**（仅归档被滤） | 中 |
| 4.3 | `server/tomorrow/memory.js:526-549`：removeFact 删 facts+histories，投影走 `projection.retire()` + `pendingProjectionDeletes:544` 队列 | 投影清理**异步**；进程崩溃则延迟到下次处理，期间旧投影仍可被读（设计如此，但无处理进度观测） | 低-中 |
| 4.4 | `server/tck/pregenerate.mjs:50`：`tck-pregenerate.json`（`lastRunDay[actor]`+`runs[].actor`）**不在** `store/index.mjs:432-449` 的 `purgeOwner` 清除范围 | 账号删除后该文件残留其 actor 运行留痕/日键 | 低-中 |
| 4.5 | 卡片删除链：`store/index.mjs:432-449` purgeOwner 清 records/runs/pins/visits/dormant + 无引用 bundle 文件删除（446 行）；`sweepExpired` 30 天保留期（380-399） | 链已覆盖；仅 4.4 一处漏 | 低 |

已修复确认（不复报）：purge 补 archive（`admin.js:262-277` + `purge-archive.test.mjs` 验收：memory.json state.archive 行随 owner 清除，损坏 fail-closed 502）。

---

## ⑤ 边界值：输入/数组/递归上限抽查

| # | 位置:行号 | 证据 | 风险 |
|---|---|---|---|
| 5.1 | `server/tomorrow/parseJsonObject.js:23-33`：`request.json()`/`arrayBuffer()` **无字节上限**；107 处引用、30+ 写端点（chat/memory/tasks/tck/generate/feedback/push/relations/…） | 对比：`authn/http.js:11,90-126` 与 admin `readJson` 有 4KB/64KB 上限。认证后任意用户可发超大 JSON → 单实例内存耗尽 OOM（无网关、无前置限体） | **高** |
| 5.2 | `app/api/chat/route.js:28-35`：先 `parseJsonObject`（全量解析）后校验 text≤2000 | 上限校验在吞完体之后，不能缓解 5.1 | 中（并入 5.1） |
| 5.3 | 已覆盖项（抽查确认）：tck store `MAX_ZIP_BYTES=5MB`/`HASH_PATTERN`/`MAX_RUNS=30`/`MAX_PINS=3`/`RETENTION_DAYS=30`（`store/index.mjs:14-21`）；gate `MAX_SOURCE_BYTES=64KB`（`gate.mjs:18`）、`literalValue` 深度 20（`gate.mjs:70`）；feedBatches limit/游标校验（`application/feedBatches.js:27-33`） | 已合规，仅记录 | — |
| 5.4 | `public/tck/host.mjs:29-50`（unzip）：解压条目数与膨胀总量**无上限**（`inflateRaw` 无 cap） | 依赖入包侧 5MB 约束；legacy/Today 真包路径若直接进 host 则 zip-bomb 面存在 | 低 |
| 5.5 | 递归抽查：`gate.mjs:42-51` AST walk 递归（64KB 源内可控）；relationGraph 按 depth 分组；未发现业务树构建的无界递归入口 | 仅记录 | 低 |

---

## ⑥ 资源泄漏：定时器

| # | 位置:行号 | 证据 | 风险 |
|---|---|---|---|
| 6.1 | `server.js:107,117,122-124,161,183,205,229,256` / `server-3803.js` 同构：全部 interval `.unref()` | 已合规；122-124 每小时占位日志 interval 无业务意义但无害 | 低 |
| 6.2 | `lib/scheduler.js:152-196`：`startScheduler` 的 60s interval 与 retryTimer **无 unref 无 stop**（`instrumentation.js:4-5` 服务端注册） | 默认 `SCHEDULER_ENABLED=0`（docker-compose:17）不启用；启用后随进程存活且测试/重启无清理句柄 | 低 |
| 6.3 | `server/tomorrow/taskWorker.js:89,145`：心跳 setInterval 有 `unref`（98）+ settle 后 `clearInterval` | 合规 | — |
| 6.4 | `app/api/chat/route.js:185-196`：SSE 心跳 finally `clearInterval` | 合规 | — |
| 6.5 | `public/qa/qa-card.js:164`：20s 兜底 `setTimeout` **无 clear**（仅靠 `pending===mine && !mine.sent` 失效判断） | 页内小泄漏（timer 到点空转一次），低 | 低 |

---

## ⑦ 安全：动态执行 / 注入 / 路径遍历 / TCK host 隔离

| # | 位置:行号 | 证据 | 风险 |
|---|---|---|---|
| 7.1 | **TCK 安全闸门可绕过（实测复现）**：`server/tck/gate.mjs:25-32` 禁 `constructor` 等**成员访问**，但解构别名 `const {constructor:c}=(()=>{}); c('return window')()` 与 `(()=>{}).bind` 变体**通过闸门**（实测 PASS，见附录 A）→ `Function` 构造器 → 页面 origin 任意 JS。宿主**无隔离**：`server/tck/host/host.mjs:4` 自认"TCK 不是沙箱"，widget.mjs 经 `import(blobURL)` 全权限执行（124-129 行）；`next.config.mjs:5` CSP `script-src 'self' 'unsafe-inline' blob:` 不拦该执行。卡片源码由模型按**用户素材**生成（`generate/tckCard.js:123-148`）→ 间接提示注入即可把恶意代码写进卡 | **严重** |
| 7.2 | `server/tck/bundler.mjs:83-88`：integrity.json 为打包时**自产 SHA-384**（非签名） | 能写 bundle 目录者（或注入存储的任意环节）可换包自签；对"AI 写码"威胁模型是纵深缺陷 | 低-中 |
| 7.3 | 动作路径（抽查确认）：`public/tck/today-tck.js:53-61` 运行时白名单 fail-closed（connector.navigate → toast 拒绝；web.open 无 taskId 拒绝）；`server/tomorrow/application/cardActions.js:16-20` L1/L2/L3 分级审批（web.open=L3 需确认回执）；`schemaV2.js:35-37` payload 校验 | 已覆盖，仅记录 | — |
| 7.4 | XSS 面（抽查确认）：`qa-card.js:68-72` esc 完整；`documents/htmlVisual.js:66-67,269` 先转义后 markdown；ooxml/xlsx 统一 `escapeXMLText`；`card-v2-renderer.js` 用 textContent；唯一 innerHTML 为静态模板+数字（`qa-card.js:298,334` esc 后拼接） | 已覆盖，仅记录 | — |
| 7.5 | 路径遍历（抽查确认）：`generate` artifacts 内容寻址+owner 校验；`ownerPurge.js:85-94` 有 symlink/realpath 边界防护；`app/api/files` 无 fs 直接读写 | 未发现遍历 | — |
| 7.6 | `server.js:36-37`：GZIP 直出仅查 cookie **存在性**（注释自认有效性由 middleware 校验），该路径在 Next 之前直接返回产品页 | 若 authn 关闭（`TOMORROW_AUTHN_ENABLED≠1`）则退化为无会话直出；当前 LAN 部署 authn=1 + middleware 302 保护 | 低 |

---

## 附录 A：TCK 闸门绕过实测输出（`C:\todaycap\tmp\gate-bypass-test.mjs`，node v24.14.0）

```
A: direct constructor member access => REJECT: 禁止访问属性：constructor
B: destructure alias of constructor => PASS(ok!)
C: shorthand destructure {constructor} => PASS(ok!)
D: indirect eval (0,eval) => REJECT: 禁止使用全局：eval
E: Object.getPrototypeOf + member constructor => REJECT: 禁止访问属性：constructor
F: destructure from Function.prototype via bind => PASS(ok!)
G: computed string constructor key => REJECT: 禁止敏感字符串：constructor
H: regex-safe: template key => REJECT: 禁止敏感字符串：constructor
```

结论：闸门静态规则对「解构取构造器」失守；`Function('return window')()` 在模块作用域可解析全局 → 拿到页面 window。

## 附：审查范围与未覆盖

- 覆盖：repo 内 `.js/.mjs/.cjs/.jsx` 业务代码（server/、app/、lib/、public/、scripts/、components/），node_modules/.next/.data 排除。
- 未覆盖：`public/tomorrow.html` 内联主页面 JS（体积 1.6MB，未逐行审）；`evals/` 与测试文件本身；SQLite WAL 崩溃恢复语义；外置部署脚本（C:\todaycap\deploy）与运维 cron。
