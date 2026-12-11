# Tomorrow 底层架构树（2026-12-11）

```
Tomorrow（Node 单进程：server.js = Next.js 15 + 语音 WS 桥 + 总节拍器）
│
├── 0. 运行形态
│   ├── server.js / server-3803.js ········ 自定义服务器入口（只留一处定时：loopScheduler）
│   ├── Next.js 页面 + /api/** 路由
│   ├── 语音 WebSocket 桥（:8091）
│   └── 外部依赖：DeepSeek（对话 / 联网 / 文件 / OCR / 语音），全部经 lib/llm.js 出站
│
├── 1. 代码分层（五层架构，archtest 强制：只能往下依赖，跨级边只减不增）
│   ├── L5 接入层 ·························· app/api/**/route.js（鉴权 / 解析 / SSE 编码，只调 L4）
│   ├── L4 应用服务 ························ server/tomorrow/application/*（用例编排）
│   ├── L3 领域与存储 ······················ memory.js · messageStore.js · usageLedger.js · agentTasks/ · runtime/*
│   ├── L2 判断与模型编排 ·················· chat/*（turn · context · reply · admission）· judge/*
│   ├── L1 基础设施 ························ lib/llm.js · fileLock · loopHeartbeat · runBuffer · storage/*
│   └── 共享契约（纯函数 / 纯数据） ········ contracts/* · runtime/runEvents.js · lib/calc.js · memory/topics.js
│
├── 2. 对话主链（一句话进来怎么走）
│   ├── 入口 ································ app/api/chat/route.js
│   │   └── 断线续传（TOMORROW_CHAT_DETACH）· runBuffer + /api/chat/runs/<turnId>/events | /cancel
│   ├── 编排 ································ application/chat.js · beginChat
│   ├── 开一轮 ······························ chat/turn.js（写用户消息 · 历史窗口 · 前情摘要）
│   ├── 组上下文 ···························· chat/context.js
│   │   ├── 记忆注入（三档：常驻 / 索引 / 按需）· memory/inject.js
│   │   ├── 最近变了 ························ memory/recentChanges.js
│   │   ├── 任务清单 · 附件 · 学到的回复风格
│   │   └── 超长截断（头 60% + 尾 40%）······ textTruncate.js
│   ├── 计划（可选，TOMORROW_PLAN_V1）······ application/planRuns.js → runtime/plan/*
│   │   └── detect → planner → execute（逐步 + 验收 + 退避重试 + 无事可做）→ receipt
│   ├── 模型回路 ···························· chat/reply.js（流式 ⇄ 工具多轮，轮数 / 时间上限）
│   └── 回合后（后台）······················ chat/admission.js（记忆抽取 / 对账 / 合并 / 归类）
│
├── 3. 模型网关 ···························· lib/llm.js
│   ├── 能力闸（未启用一律 mock）
│   ├── 熔断器（连续失败断开 → 冷却 → 半开探针）
│   ├── 重试（429 / 5xx / 未发出）+ 超时（区分超时与用户取消）
│   ├── 降级链（TOMORROW_MODEL_FALLBACK：主型号不可用 → 次级型号一次）
│   ├── 计费预占 ··························· billing/providerDispatch.js
│   └── 按角色选模型 ······················· judge/roleModel
│
├── 4. 能力层 ······························ runtime/
│   ├── 登记 ································ catalog.js（风险 / 可安全重复 / 超时 / 日配额）
│   ├── 统一调用 ···························· registry.invoke
│   │   └── 开关 → 使用面 → 调用者 → 参数 → 外部确认 → 日配额 → 超时 → 记用量 → capability.invoked
│   ├── 具体能力
│   │   ├── 内置工具 ························ lib/tools.js（天气 / 资讯 / 任务增删改 / 文档 / 可视化页 / 提问）
│   │   ├── 计算工具（TOMORROW_CALC_TOOLS）··· lib/calc.js（date_calc / calc）
│   │   ├── 技能 ···························· lib/skills.js + skills/engine.js
│   │   ├── 记忆查询 ························ memory/searchTool.js
│   │   ├── 后台任务派发 ···················· agent_task_*
│   │   ├── 官方全家桶 ······················ 联网 / 读网页 / 文件 / OCR
│   │   └── 连接器（TOMORROW_CONNECTORS_V1）·· capabilities/connector/*（状态机 · 密文令牌 · 本地日历样例）
│   └── 用量 ································ runtime/capUsage.js
│
├── 5. 后台任务 ···························· agentTasks/ + application/agentTasks.js
│   ├── 状态机：queued → planning → running ⇄ pending_user_answer → succeeded / failed / cancelled
│   ├── 执行者工具：搜索 / 读网页 / 查记忆 / 问用户 / 完成
│   ├── 停下等回答：存执行现场，回答后接着做
│   ├── 断点兜底：25 分钟没动静 → 失败并说明
│   └── 预算 ································ budget/agentTaskBudget.js
│
├── 6. 记忆 ································ memory.js + memory/*
│   ├── 写入
│   │   ├── 抽取 ···························· memoryExtract.js（主题 theme + 目标 goal 当场写）
│   │   ├── 直写 / 候选 ····················· memory/autoCommit.js（一次性请求过滤 · 敏感转候选）
│   │   ├── 过时对账 ························ memory/outdated.js（旧事实失效，可撤回）
│   │   ├── 合并 ···························· mergeDuplicates（规则）+ mergeChosen（模型）
│   │   ├── 任务联动 ························ memory/taskLink.js（任务完成 / 取消 → 计划失效）
│   │   └── 补归类 + 目标判定 ················ memory/topics.js + memory/goal.js
│   ├── 读取
│   │   ├── 三档注入 · 全文检索侧车 · 别的对话原话 · 新鲜度标记
│   │   └── 关于它自己 ······················ application/agentCommitments.js（它答应过的事）
│   ├── 夜间 ································ nightlyRunner.js（刷新 / 压缩 / 过期 / 反思，一次落盘可回滚）+ diaryService
│   ├── 审计 ································ 版本史（四哈希链）+ changeLog（完整变更记录）
│   └── 用户控制 ···························· 记忆页看改删 / 已过时撤回 / 这次不记 / 导出 / 清除
│
├── 7. 主动与投递
│   ├── 卡片 ································ tck/*（今日卡生成 · 口味 · 素材源）
│   ├── 推送守护 ···························· pushGuardian.js
│   ├── 投递管道（G3）
│   │   └── 事件契约 v2 → 准入三路（fast / queue / refuse）→ 重要度 + 延迟记账 → 9 态执行结果 → 投递台账
│   └── 反馈学习 ···························· 打扰预算 · 时机画像 · 口味 · 回复风格 · 别再提
│
├── 8. 调度与心跳
│   ├── 总节拍器（G1）······················ loopScheduler.cjs（到期表驱动全部回路）
│   │   ├── 秒 / 分钟级：推送守护 · 例程 · 卡片预生成 · 任务租约回收 · 管理队列恢复
│   │   ├── 分钟级打捆 ······················ bundleLoop.js
│   │   ├── 天级调阈（影子）················· thresholdTune.js
│   │   └── 夜间 3 点重建（3–9 点补跑）
│   ├── 作业内核 ···························· kernel/scheduler.js（单飞 / 车道 / 预算闸 / 超时）
│   └── 心跳与看门 ·························· loopHeartbeat.js + loopWatch.cjs（停摆 / 连败告警 → 落盘 + webhook）
│
├── 9. 数据底座
│   ├── app.sqlite ·························· 主库（任务 / 事件 / 投递 / 反馈 / 关系 / 连接器…，54 张表，迁移 001–051）
│   ├── tomorrow.sqlite ····················· 迁移库（storage/tomorrowDb.js，表结构 v4）
│   │   ├── tm_messages ····················· TOMORROW_STORE_MESSAGES = json | dual | sqlite
│   │   ├── tm_usage ························ TOMORROW_STORE_USAGE
│   │   ├── tm_agent_tasks ·················· TOMORROW_STORE_AGENT_TASKS
│   │   └── tm_memory ······················· TOMORROW_STORE_MEMORY（7 集合：facts/histories/profiles/…，一行一条）
│   ├── memory.json + memory.json.fts.sqlite ·· 记忆（json 默认；dual/sqlite 时 FTS 旁库仍在，按 facts 自动重建）
│   ├── authn.sqlite · billing.sqlite ······· 独立域库
│   ├── 其余 *.json ························· 约 50 个小旁路存储（文件锁 + 原子写）
│   └── 数据纪律 ···························· 数据地图（每个文件都写清删号怎么清）· 导出 · 清除
│
└── 10. 横切机制
    ├── 身份隔离 ···························· 一切按 actor 分区 · ownerSession
    ├── 事件名表 ···························· runtime/runEvents.js（31 个事件，扫源码防漂移）
    ├── 账本 ································ 运行账本（父子 / 会话分组）· 能力用量 · 模型用量
    ├── 开关治理（G4）······················ 95 个功能开关 · stage / owner / reviewBy · 白名单灰度
    ├── 观测 ································ /api/health?detail=1（loops / alerts / storeParity）· 管理台
    ├── 评测 ································ bench12（12 维度）· eval100 · 记忆基准 · 跨会话评测 · 回放
    └── 门禁 ································ 全量测试 4239 · 五层 / 开关登记 / 数据地图 / 事件名 / 开库点 · launch-preflight 上线体检
```
