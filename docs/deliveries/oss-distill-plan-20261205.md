# 开源蒸馏整合方案 + DeepSeek 全家桶接入规划（2026-12-05）

> 依据：4 线蒸馏报告（C:\todaycap\distill-*.md）+ 七刀成熟度 + DeepSeek 现状盘点

## 一、调研结论（项目清单）

| 项目 | 可学机制 | 对应我们的缺口 |
|---|---|---|
| nanoMuse（Muse 复刻） | 记忆维护"模型提议程序决定"+before/after 账本撤销；IDF 检索（CJK bigram） | ②记忆维护撤销 |
| OpenBot nightly | 事件日志+读投影；人审闸门 | ⑤审批 UI 参考 |
| OpenBot CopilotKit | 审计先行；handoff 四不变量 | ⑥意图路由回执 |
| MemoryOS（EMNLP Oral） | 热量驱动三级晋升+遗忘 | ④分层遗忘 |
| MemMachine | prof+citations 画像溯源 | ③画像溯源 |
| engram | SQLite+FTS5 全文检索 | ①检索 |
| Mem0（70k） | 事实抽取+多信号检索 | ①检索+抽取质量 |

## 二、复用整合建议（按优先级）

### P0：记忆检索升级（先做，用户可感）
- 现状：memory.json 线性扫（量大了慢/不准）
- 方案：SQLite FTS5 索引（事实表全文检索）+ 关键词 IDF（nanoMuse 的 CJK bigram 方案——中文友好，无需 embedding API）
- 复用：engram 的 FTS5 schema + nanoMuse 的 IDF 加权
- 成本：低（SQLite 已有 FTS5 支持，不引外部依赖）

### P1：画像溯源（补 GPT 评估的"依据变更及时撤下"）
- 现状：画像 profiles 无来源联结
- 方案：MemMachine 的 citations 表（profile_id ↔ fact_id 溯源）——画像每条可追溯来源事实，事实删除/更正→画像失效传播
- 成本：中（一张表+失效传播逻辑）

### P2：记忆维护+撤销（信任建设）
- 现状：只有候选→确认，没有"合并重复/删除过期/改错可回滚"
- 方案：nanoMuse"模型提议、程序决定"（tidy 守卫：合并词必须来自原句/用户行不自动删/每 pass ≤20%）+before/after 账本可 restore
- 成本：中（账本表+守卫规则）

### P3：分层+遗忘（能力上限）
- 现状：候选/正式两层
- 方案：MemoryOS 热量晋升（短/中/长三级，H=αN_visit+βL_interaction+γR_recency）+遗忘（FIFO+LFU+24h 衰减+容量上限）
- 成本：高（三级存储+晋升任务）——建议数据量起来后再做

### 横向参考（不重做）
- OpenBot handoff 四不变量 → 我们的 intentRouter 加"handoff 回执"（低成本）
- 人审闸门 UI → 我们的记忆确认页参考其呈现（现有确认/不对按钮够用）

### 明确不抄（防过度工程）
- Neo4j 图数据库（我们用 SQLite 关系够）
- Mem0 的 embedding 管线（DeepSeek 无 embedding API，用 FTS5+IDF 够）
- 多 agent 协作协议（我们有 DSH lead 收口机制）
- nanoMuse 跨设备沙箱（我们 H5 单端）

## 三、DeepSeek 全家桶 API 接入规划

### 现状
```
lib/llm.js：BASE=api.deepseek.com，MODEL=deepseek-chat（单模型）
REAL_MODEL_ENABLED 门禁 + mock 回退（测试安全）
→ 全家桶目前只用了 deepseek-chat（V3）
```

### 分功能接入规划

| 功能 | 建议模型 | 理由 | 成本/风险 |
|---|---|---|---|
| **聊天**（主对话） | deepseek-chat（V3）+ stream | 现状已通；流式响应 | 无 |
| **记忆抽取**（chat→事实抽取） | deepseek-chat + JSON 结构化输出 | 现状用；可加 output_schema 提高结构化稳定 | 低 |
| **判断**（judge 独立评估候选） | **deepseek-reasoner（R1）** | 判断需要推理链（verdict+理由）——旁路对照用（不直接上线） | 中（成本×2-3；只用于评估集旁路） |
| **分类**（四轴标签生产者） | deepseek-chat + 少样本 prompt | 补"无裸文本推断"缺口——上游标签生产者 | 中（需独立评估达标才用） |
| **简报/生成润色** | deepseek-chat | 现状 | 无 |
| **检索 embedding** | ❌ DeepSeek 无 embedding API → 用 FTS5+IDF（本地，零 API 成本） | 见 P0 | 无 |

### 接入原则
```
① 每个接入点：REAL_MODEL_ENABLED 门禁 + mock 回退 + 测试（现状模式保留）
② reasoner 只用于旁路评估（judge 独立对照），不接主裁决（等评估达标）
③ 成本护栏：reasoner 调用限频/预算（评估集批量跑，不是实时）
④ 模型选择可配（env 变量）——同 lib/llm.js 模式扩展 MODEL 矩阵
```

### 实施顺序
```
第一批（低成本高价值）：
  · P0 记忆 FTS5+IDF 检索
  · DeepSeek 接入：记忆抽取结构化输出（output_schema）+ 分类标签生产者（旁路）
第二批（中成本）：
  · P1 画像溯源 citations
  · DeepSeek 接入：judge 旁路评估用 reasoner（跑 40 例你标注的集）
第三批（高成本，等数据量）：
  · P2 记忆维护撤销 / P3 分层遗忘
```

## 四、交用户决策

```
① 复用整合：P0（FTS5检索）先做吗？P1/P2/P3 顺序认可吗？
② DeepSeek：reasoner 用于判断旁路评估认可吗？（成本高，只在评估集跑）
③ 分类标签生产者（chat+少样本）认可吗？（补 9.6% 缺口的第一步）
④ 明确不抄清单认可吗？
```
