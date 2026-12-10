# 后台任务读链接改官方 Fetch（cc 复审第七节 · P0）

- 日期：2026-12-10
- 分支：`fix/p0-bgtask-official-fetch`（独立 worktree，基线 master `e3909ef`）
- 来源：`docs/plan/DSH-全局平衡与测试清单-20261210.md` §六 D5 / §七「后台任务（agentTasks/executor）仍用自写 web_fetch（直连网页，常被拦）→ web_fetch 换官方 Fetch/read_url」
- 报告：`C:/todaycap/suite-p0-web-fetch.md`

## 1. 问题

后台任务执行者（`server/tomorrow/agentTasks/executor.js`）的 `web_fetch` 一直是本机直连（`capabilities/web-fetch/index.js`）：出口 IP、站点反爬、验证页都会让「读原文」失败，交卷只能拿搜索摘要当线索 → 卡片「后台查到」原文命中率低。对话侧的官方联网工具（`deepseek_web_search` / `deepseek_read_url`，`chat/suiteIntent.js`）没有覆盖后台任务。

## 2. 官方口径（`api-docs.deepseek.com/zh-cn/guides/search/`，2026-12-10 核）

| 项 | 事实 |
|---|---|
| Fetch 接口 | `POST https://api.deepseek.com/v1/tools/fetch`，body `{ url }`（≤8192、含 host 的 http/https、不能带账号密码）→ 200 `{ title, content }`，`content` 是 **Markdown 正文** |
| 错误 | 400 参数/JSON、401 key、402 余额、403 安全策略拒绝、404 抓不到可用内容、408 读请求体超时、413 体过大、429 QPS、500/504 服务端/下游超时 |
| 计费 | Search / Fetch 各 **5 元 / 1000 次成功请求**；只有 HTTP 200 且返回正文才计费，失败/无正文/超时不计费；与 token 无关 |
| 限速 | 账号级 Fetch 25 QPS，目标域名另有 QPS（超了 429） |
| 服务端工具 | 对话里的 `deepseek_web_search` / `deepseek_read_url` **不计费**（只算 token）；但它们是服务端工具，**不能与普通 function tools 混用**，且 `read_url` 读的是用户消息里的链接 |

**为什么不用 `deepseek_read_url`**：后台执行者是 function-call 循环、自己挑网址，既不能把服务端工具混进这个循环，也不适合为「读一页」再起一轮模型调用（正文要模型复述，截断/改写会破坏「只返回真实原文」的红线；6000 字输出按 token 约 0.05 元/页，反而是 Fetch 的 10 倍）。**后台任务用 Fetch JSON API 是正确的官方能力**。

## 3. 实现

| 文件 | 改动 |
|---|---|
| `capabilities/web-fetch/official.js`（新） | 官方 Fetch 客户端：请求形状/错误码按文档映射、`DEEPSEEK_BASE_URL` 拼 `/v1/tools/fetch`、25s 超时、Markdown→纯文本、截 6000 字、验证壳标 `weak`、返回 `requests:1`（**L1 不写账本**） |
| `capabilities/web-fetch/guard.js`（新，从 index.js 拆出） | SSRF 守卫共用：本机/内网/保留地址/带账号密码一律不发给第三方；**本机 DNS 解析不了 ≠ 不安全**（这一种交给官方去试，官方可能解析得到） |
| `capabilities/web-fetch/index.js` | 新增 `fetchPage()`：官方优先（≥40 字且不是验证页）→ 自写直连兜底 → 两边都只有壳时返回最长一份并标 `weak`；失败透出自写直连原因 + `official` 错误码；原 `webFetch()` 行为零改动 |
| `agentTasks/tools.js` | `web_fetch` 接 `fetchPage()`；官方成功按次记 `usageLedger`（kind=`fetch`，L2 记账）；`fetchers`/`record` 仅测试注入 |
| `agentTasks/executor.js` | `weak` 结果回给模型时加一句「像验证/拦截页，别当依据用」 |
| `usageLedger.js` | `USAGE_KINDS` 加 `fetch`；`PRICE.fetchPerRequest=0.005`；`costOf/recordUsage` 支持 `requests`；`usageSummary` **懒加载** `fetch` 桶（没有 fetch 账时旧响应逐字不变） |
| 开关 | `TOMORROW_TASK_OFFICIAL_FETCH`（默认 `1`；`=0` 完全回到自写直连），登记 `docs/env-registry.json` + `.env.example` |
| `archtest/layer-review.json` | `executor.js` / `tools.js` 的责任证据行随文件位移更新（五层护栏要求） |

五层护栏：官方 Fetch 在 L1（能力）只返回结果，记账放 L2（`agentTasks/tools.js`）——`official.js` 不 import `usageLedger`，`archtest/fiveLayers` 新增跨级边 0。

## 4. 实测（2026-12-10，真 key、真网页）

**① 同一批真实网址：改前（自写直连）vs 改后（`fetchPage`）**（命中 = 读到 ≥120 字且不是验证/拦截页）

| 网址 | 改前 | 改后 |
|---|---|---|
| wingontravel 雪极星攻略 | ✅ 2876 字（含大量导航） | ✅ 官方 1026 字（干净正文） |
| tw.trip.com 雪极星 | ✅ 152 字 | ✅ 152 字（官方 404 → 直连兜底） |
| trip.com 雪极星 | ✅ 279 字 | ✅ 279 字（官方 404 → 直连兜底） |
| d.drcnet 中央经济工作会议 | ❌ `fetch.empty` | ✅ 官方 2862 字 |
| zhihu 问题页 | ❌ 403 | ❌ 403（官方 404 + 直连 403） |
| mp.weixin 3 篇 | ❌ 失败 | ❌ 失败（两边都只有验证壳） |

n=8：改前命中 **3**，改后命中 **4**；其中官方直接命中 **2**，官方失败被直连救回 **2**。两类能力互补——官方能拿到本机拿不到的（drcnet），本机能拿到官方 404 的（trip 系）。

**② 真模型后台任务**（`deepseek-flash` 执行者 + 真联网，默认工具链）

- 任务：「查杭州雪极星城市滑雪中心 2026 票价/营业时间/购票渠道」
- 结果：**succeeded**，108s，模型 9 次调用 / 96,897 token，工具 16 次（6 次搜索 + 10 次读网页）
- 交卷报告：给出限时票 ¥168 起、学生票 ¥108/¥69.9、不限时 ¥179/¥268、营业时间与停止入园时间、购票渠道，8 条来源、正文里 `[n]` 逐条标注；两处来源冲突如实并列（停止入园 16:30/18:00）
- 期间 `web_fetch` 成功读到原文的页面：去哪儿、携程、永安（2 页）、雪纳瑞、大河票务、Hopetrip、游侠客；1 页 403（dahepiao）如实记失败

**③ 计费**：该任务 `usage.json` 里 `kind:"fetch"` **7 条 / 7 次请求 / 0.0350 元**（示例事件 `{"kind":"fetch","model":"deepseek-fetch","requests":1,"cost":0.005}`）；`/api/tomorrow/usage` 的 `byKind.fetch` 可见，未产生 fetch 账时旧响应形状不变。

## 5. 测试

- 新增 `server/tomorrow/agent-tasks-official-fetch.test.mjs`（13 例）：请求形状/鉴权、文档 10 个错误码、200 空正文、SSRF（内网/账号密码/DNS 失败仍交官方）、计费只记成功、回落顺序（404/403/验证壳）、开关关闭、执行器接线与 `weak` 提示。
- 更新 `usageLedger.test.mjs`（fetch 计价 5 元/1000 次、懒加载桶、旧 byKind 形状不变）。
- 全量 p5：见 §7。

## 6. 风险与后续

- **429**：官方账号级 25 QPS、目标域名另有 QPS；执行者本来就有工具次数上限（16 次/任务），暂不加并发控制/缓存。
- **402 余额不足**：会回落自写直连（免费）保证可用，但失去官方能力；成本在 `byKind.fetch` 可查（O3 观察项）。
- **额度维度未加**：`billingLedger` 的 `dimension` 有 CHECK 约束，新增维度要 schema 迁移；本轮按任务要求只做 usageLedger 成本账，「每人每日 Fetch 次数上限」留作后续。
- **官方也会读到验证壳**：`weak` 只提醒模型别当依据，暂不做二次重试/换镜像。

## 7. 验收

```bash
cd <worktree>
node --test server/tomorrow/agent-tasks-official-fetch.test.mjs   # 13/13
node --test server/tomorrow/usageLedger.test.mjs                  # fetch 计价/形状
node server/tomorrow/archtest/fiveLayers.test.mjs                 # 五层无新增跨级边
node scripts/run-p5.cjs                                           # 全量 p5（见报告数字）
TOMORROW_TASK_OFFICIAL_FETCH=0 ...                                # 回滚：只用自写直连
```
