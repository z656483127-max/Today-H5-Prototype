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
- `prefetchSemanticRecall`：`ok=false, code=embed.upstream_error`，耗时 ~155ms（未挂起）；`stats.failures=1, timeouts=0, notConfigured=0`；索引文件**未写**（`indexWritten=false`）。
- fail-open：随后词面查询「出差 东航」→ `ftsMatchesFact=true`、`hybridMatchesFact=true`、不抛；`hybridSemantic={used:false,count:0,code:'cooldown'}`（30s 失败冷却，避免每轮都等 403）。
- 结论：**真实向量未取得**，真机命中/延迟/`TOMORROW_SEMANTIC_MIN_SCORE` 标定待有效 key；功能在有效 key 下预期工作（fake 测试覆盖语义链路），无 key/403/超时下行为 = 原 FTS（测试 + 本证据覆盖回退）。

## 备注

- 该证据文件属于合成数据产物，不含任何生产事实原文；`.env.local` 不进仓库。
- 如 key 恢复：重跑脚本，`real.prefetch.ok=true` 时应看到 `rawProbe.dim=1024`、`failOpenFts.hybridSemantic.used=true` 与 `stats.lastTopSimilarity`；据此再用副本数据标定阈值。
