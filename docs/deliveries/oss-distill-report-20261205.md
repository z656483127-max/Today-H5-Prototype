# 开源蒸馏调研与整合执行报告

> 日期：2026-12-05 · master 7757fd4 · 执行：DSH 多 agent（4 线调研 + 4 线整合）

---

## 一、调研对象（GitHub 开源项目）

### Muse 类复刻与个人 Agent

| 项目 | 说明 | 核心机制 |
|---|---|---|
| **nanoMuse**（nano-muse/nanoMuse） | Meta Muse 的开源复刻——个人 agent：记住你、不可逆操作前先问、跨设备 | 记忆维护"模型提议、程序决定"+before/after 账本可撤销；IDF 检索（CJK bigram） |
| **OpenBot**（nightly-labs） | local-first 桌面工作区，持久 AI 队友 | 事件日志+读投影；mailbox 队列；ACP 进程适配器 |
| **OpenBot**（CopilotKit） | 自托管替代闭源 AI bot | 网关 resolve→policy→audit→act fail-closed；审计先行；handoff 四不变量 |

### 高评分开源记忆系统

| 项目 | 亮点 |
|---|---|
| **MemoryOS**（BAI-LAB，EMNLP 2025 Oral） | 记忆操作系统：短/中/长三级 + **热量驱动晋升**（H=αN+βL+γR）+ 遗忘（FIFO+LFU+24h 衰减） |
| **MemMachine** | prof 表（两级 KV）+ **citations 溯源**（画像↔来源对话联结） |
| **engram** | SQLite+**FTS5 全文检索**，单 Go 二进制 |
| **Mem0**（70k★） | 事实抽取+多信号检索（业界最大） |
| 清单 Top10 其余 | Cognee 33.8k（KG）/ Graphiti-Zep 33.3k（双时态图）/ Supermemory 32k / MemOS 12.6k（含 DSH 插件）/ Honcho 8.4k（后台画像推导）/ Letta 4k（自编辑记忆块）/ LangMem（程序性记忆） |

---

## 二、蒸馏对照（Tomorrow 缺的 6 项）

| # | 机制 | 来源 | 我们的现状 | 缺口 |
|---|---|---|---|---|
| ① | FTS5+IDF 检索 | engram + nanoMuse | JSON 线性扫 | 量大了慢/不准 |
| ② | 记忆维护+撤销（账本 restore） | nanoMuse | 只有候选→确认 | 无合并/删除/回滚 |
| ③ | 画像溯源 citations | MemMachine | 画像无来源联结 | "依据变更撤下"做不到 |
| ④ | 分层+遗忘 | MemoryOS | 只有候选/正式两层 | 无晋升/遗忘 |
| ⑤ | 人审闸门 | OpenBot | ✅ 已同构（候选确认） | 可参考其 UI |
| ⑥ | handoff 回执四不变量 | CopilotKit OpenBot | intentRouter 无防环/回执 | 路由失联无感知 |

---

## 三、整合执行成果（4 线）

| 内容 | 提交 | 做了什么 | 验证 |
|---|---|---|---|
| **P0 记忆检索** | 0f6138a | FTS5 侧车索引（`<memory.json>.fts.sqlite`，node:sqlite 零依赖）+ 中文 bigram token + IDF 排序（Σlog(N/df)+整句加分）+"匹配优先、最近兜底"；无 FTS5 → 线性扫同款排序（**两引擎结果一致锁定**） | memorySearch 测试 + 现有 memory 不回退 |
| **P1 画像溯源** | cebf2b7 | readMemoryProfileCitations：entries[].basis 正向 + byFact 反向 + sourceStatus（valid/missing/stale/unknown）；删除/更正→失效传播 | 溯源测试锁定 |
| **DeepSeek 接入** | 257c785 | lib/llm.js MODEL_MATRIX（CHAT_MODEL=deepseek-chat / REASONER_MODEL=deepseek-reasoner，env 可配）；记忆抽取结构化输出；**分类标签生产者 labelProducer**（chat+少样本→四轴，旁路，confidence+unknown 允许） | llm-matrix/admission-structured/labelProducer 测试 |
| **意图路由回执** | 61442f7 | routeIntentStamped（部署端盖戳：routeId FNV-1a+handoff{target,hop,maxHops,stampedAt,via}）；hop>上限→ak7-hop-limit-exceeded；目标在 via→ak7-handoff-loop；失败→**显式回执说出口**（不静默） | intentRouter.handoff 测试 + 冻结 SSE 契约零回退 |

---

## 四、DeepSeek 全家桶接入规划

### 现状
```
lib/llm.js：BASE=api.deepseek.com，单模型 deepseek-chat
→ 扩展后：CHAT_MODEL + REASONER_MODEL 双档矩阵（env 可配）
```

### 分功能模型选择

| 功能 | 模型 | 状态 |
|---|---|---|
| 聊天 | deepseek-chat + stream | ✅ 已用 |
| 记忆抽取 | deepseek-chat + 结构化输出 | ✅ 已做（admission 结构化） |
| **判断旁路评估** | **deepseek-reasoner**（R1） | ⏳ 建议下一批（成本×2-3，只跑评估集） |
| **分类标签生产者** | deepseek-chat + 少样本 | ✅ 已做（labelProducer 旁路） |
| 检索 embedding | ❌ DeepSeek 无 embedding API → 用 FTS5+IDF（零成本） | ✅ 已做 |

### 接入原则
```
① 每点：REAL_MODEL_ENABLED 门禁 + mock 回退（测试安全）
② reasoner 只旁路评估，不接主裁决（等评估达标）
③ 模型 env 可配（MODEL_MATRIX）
```

---

## 五、验证与收口数据

```
✅ 全量测试 2650/2650 全绿（新增 5 个测试文件）
✅ archtest 归层修复（labelProducer L2 + intentRouter 证据行）
✅ 已推 GitHub（7757fd4）
✅ 工作区干净
```

---

## 六、明确不抄（防过度工程）

```
· Neo4j 图数据库（SQLite 关系够用）
· Mem0 embedding 管线（DeepSeek 无 embedding API，FTS5+IDF 够）
· 多 agent 协作协议（有 DSH lead 收口）
· nanoMuse 跨设备沙箱（H5 单端）
```

---

## 七、剩余（方案第三批，建议等数据量）

```
⏳ P2 记忆维护+撤销（nanoMuse 账本 restore）——信任建设
⏳ P3 分层+遗忘（MemoryOS 热量晋升）——能力上限
⏳ reasoner 用于 judge 旁路评估——等独立标注集到位
→ 建议：先跑真实使用积累记忆数据，数据量起来再做 P2/P3（避免过早优化）
```

---

## 八、报告清单

```
蒸馏报告：C:\todaycap\distill-{nanomuse,openbot-vs-tomorrow,3,agent-memory}.md（4 份）
整合方案：docs/deliveries/oss-distill-plan-20261205.md
本报告：docs/deliveries/oss-distill-report-20261205.md
代码提交：0f6138a / cebf2b7 / 257c785 / 61442f7 / 7757fd4
```
