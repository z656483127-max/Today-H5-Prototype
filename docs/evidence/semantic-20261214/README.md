# W1 语义检索 · 证据（2026-12-14）

- 脚本：[scripts/evidence-semantic-20261214.mjs](../../../scripts/evidence-semantic-20261214.mjs)（**只碰合成数据 + `os.tmpdir()` 临时目录**；不读/写生产数据、不部署、不打印密钥；`DASHSCOPE_API_KEY` 只在进程内从 `.env.local` 读）
- 机器可读结果：[evidence.json](evidence.json)
- 复跑：`node scripts/evidence-semantic-20261214.mjs`（从仓库根目录；`--out=...` 可改输出路径）

## 结果摘要（2026-12-14 本轮）

### ① fake embedding（确定性 8 维概念向量，不联网）— 全链路通过

| 项 | 结果 |
| --- | --- |
| 数据 | 合成 3 条：「已经搬家到西安」「我喜欢喝美式咖啡」「我出差都坐东航」 |
| 查询 | 「我住在哪个城市」（与目标事实**零 bigram 重合**） |
| 纯 FTS 对照 | `ftsOnly.matched=false`（`text=''`） |
| `memory_search` hybrid | `matched=true`，`semantic={used:true,count:1}`，只中「已经搬家到西安」；返回不含 similarity/score |
| 索引 | `entries=3`，`model=text-embedding-v3`，`dim=8`，`storesRawText=false`（只存 hash+向量） |
| 聊天召回路径 | `prefetchSemanticRecall` → `cachedSemanticRecall` → `retrieveMemory` R6：`byReason={'R6-语义相关':1}`，命中「已经搬家到西安」，`reasons=[]`（不拼「因为你提到了…」） |
| fake 延迟 | 预取+同步读+ R6 合计 ~1ms（进程内 fake，不含网络；不是真实 embedding 延迟） |

### ② real（默认 DashScope 客户端，合成数据 + 独立临时索引）— 上游 403，按约定 fail-open

- `.env.local` 的 `DASHSCOPE_API_KEY` 存在（`keyConfigured=true`），但 DashScope 返回：

  ```
  embed.upstream_error: embedding HTTP 403
  {"code":"AccessDenied","message":"Access denied by API-Key restrictions.","request_id":"..."}
  ```

  （`evidence.json` → `real.rawProbe.detail`；同一 key 对 native v3、OpenAI 兼容 v3/v4 端点均 403 `AccessDenied`，`dashscope-intl` 为 401 `invalid_api_key`；见本轮排查记录/回报。）
- `prefetchSemanticRecall`：`ok=false, code=embed.upstream_error`，耗时 ~150–220ms（未挂起）；`stats.failures=1, timeouts=0, notConfigured=0`；索引文件**未写**（`indexWritten=false`）。
- fail-open：随后词面查询「出差 东航」→ `ftsMatchesFact=true`、`hybridMatchesFact=true`、不抛；`hybridSemantic={used:false,count:0,code:'cooldown'}`（30s 失败冷却，避免每轮都等 403）。
- 结论：**真实向量未取得**，真机命中/延迟/`TOMORROW_SEMANTIC_MIN_SCORE` 标定待有效 key；功能在有效 key 下预期工作（fake 测试覆盖语义链路），无 key/403/超时下行为 = 原 FTS（测试 + 本证据覆盖回退）。

## 合并后验证（verify/semantic @ `origin/master` 240fc6b9，2026-12-14 13:4x UTC）

- 环境：`C:\todaycap\wt-semantic`（`verify/semantic` 分支）合并后代码；**数据副本** `C:\todaycap\w1-verify-data`（从 `C:\todaycap\view-data` 复制 `memory.json / messages.json / relations.json / tomorrow.sqlite*`；生产 `view-data` 未写）。beta05 的 owner 经 `C:\todaycap\view-authn\authn.sqlite`（只读）映射为 `own-…`（脱敏），副本中 65 条生效 global 事实，含目标事实（搬家/西安，原文不落仓库）。查询在副本上经真实 `memory_search` hybrid 与真实 `prepareOwnerReply` 入口执行，无 LLM 调用。
- 机器可读摘要：[merged-verify-summary.json](merged-verify-summary.json)（**已脱敏**：不含生产事实原文/factId/owner id，只留计数/布尔/code/错误信息）。
- 原始输出（含数据副本字段）留在仓库外：`C:\todaycap\w1-verify\merged-verify-raw.json`，供 lead 现场核对，**未提交**（避免把生产数据写进 git）。

| 场景 | 结果 |
| --- | --- |
| 合并后测试 | `node --test server/tomorrow/memory-semantic.test.mjs` → 15/15 通过；`tsc --noEmit` 0 |
| capability | 带 key `probe()` → `{ok:true, detail:'阿里 text-embedding-v3 已配置（1024 维）'}`（**只判 key 非空，不联网**）；同一 key `run()` → `embed.upstream_error / embedding HTTP 403 / AccessDenied: Access denied by API-Key restrictions.` |
| 真实 key（TOMORROW_SEMANTIC_RECALL=1）memory_search「我住在哪个城市」 | `ok:true`，`semantic={used:false,count:0,code:'embed.upstream_error'}`；回退 FTS（只返回含「我住在哪…」的原话，**不含**目标事实）；`stats: failures=1,timeouts=0,notConfigured=0,lastError='embed.upstream_error: embedding HTTP 403'`；索引未写（403 属预期 fail-open） |
| 真实 key memory_search「我搬家了吗」 | `ok:true`，`semantic.used:false, code:'cooldown'`（30s 失败冷却）；FTS 词面「搬家」命中目标事实（回退可用） |
| 真实 key 聊天召回 `prepareOwnerReply('我住在哪个城市')` | `ok:true`；`included:[]`、系统提示无目标事实（`sysHasTarget=false`，也不在常驻/索引）→ **403 下语义链路不可用，纯 FTS 找不到换说法**（符合当前 key 受限的预期） |
| 无 key | 「我住在哪个城市」/「我搬家了吗」均 `ok:true`、`semantic.code:'embed.not_configured'`、不抛；「搬家」仍由 FTS 命中目标；`stats.notConfigured=2, failures=0`；聊天 `prepareOwnerReply` `ok:true`、`included:[]` |
| 模拟有效 key（注入 8 维 fake embedding，仅证链路） | `prefetchSemanticRecall` 同步 65 条（`added=65`）；`cachedSemanticRecall('我住在哪个城市')` → 命中目标；`retrieveMemory` R6 `byReason={'R6-语义相关':1}`；真实 `prepareOwnerReply` `included=[{目标事实, reason:'R6-语义相关'}]`、`sysHasTarget=true`、`【本轮查到的记忆】` 只含该条 |
| 3803 观测 | 3803 在监听；`GET /api/health?detail=1` 未登录返回 401（detail 需登录）。合并后 health route 源码未包含 semanticStats 字段 → 当前可观测项以模块 `semanticStats()` 为准（`enabled/configured/failures/timeouts/notConfigured/lastError/cooldownUntil/lastTopSimilarity/...`） |

> 结论：合并后语义代码行为与 W1 分支一致；真实 embedding 仍被 DashScope key 限制（403），**仅 fake 测试 + fail-open 已验证，真实向量待授权/换 key**；一旦 key 可用，真实数据副本上「我住在哪个城市」→ 目标搬家事实的 R6 命中链路已由 fake 模拟证明可用，但仍需真实向量标定 `TOMORROW_SEMANTIC_MIN_SCORE`。

## 备注

- 该证据文件属于合成数据产物，不含任何生产事实原文；`.env.local` 不进仓库。
- 如 key 恢复：重跑脚本，`real.prefetch.ok=true` 时应看到 `rawProbe.dim=1024`、`failOpenFts.hybridSemantic.used=true` 与 `stats.lastTopSimilarity`；据此再用副本数据标定阈值。
