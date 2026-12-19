import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dependencies, importEdges, localTarget, parseProgram } from './importGraph.mjs';
import { layerOf as historicalLayerOf } from './fiveLayersHistorical.mjs';

export const target = 40;
// 完整运行时图（complete）的棘轮基线：批次前 111；本批收敛后实测 37。
// 按“只减不增、随收敛逐批下调”记 56（本批记录值，含并行整合余量），下一批下调至实测值。
export const completeTarget = 56;
export const root = fileURLToPath(new URL('../../../', import.meta.url));
const floor = 'server/tomorrow/';
const inHistoricalScope = file => /^(server|app\/api|public|lib|components)\//.test(file);

// Files introduced since 6174355 outside its mapped directories. Each entry is
// reviewed by responsibility. Pure code dictionaries are the only shared exclusions.
const additions = new Map();
// 2026-12-14 工作闭环（后端优先·工作与生成）：工作域时间解析（纯函数，shared-contract）+ 工作动作应用服务（L4）
// + 产物登记表（L3）+ 生成管线（L4）。L2 chat/reply 不直接依赖 workActions：执行器由 L5 聊天入口以 toolContext 注入。
additions.set('server/tomorrow/workTime.js','shared-contract');
additions.set('server/tomorrow/application/workActions.js',4);
additions.set('server/tomorrow/application/workMemory.js',4);
additions.set('server/tomorrow/workArtifactStore.js',3);
additions.set('server/tomorrow/generate/workPipeline.js',4);
// 第二轮（2026-12-14）：追问跟进状态（L3）+ 到点投递记录（L3）+ 到点投递应用（L4）
additions.set('server/tomorrow/workFollowupStore.js',3);
additions.set('server/tomorrow/workDeliveryStore.js',3);
additions.set('server/tomorrow/application/workDelivery.js',4);
// P0-6 内测运维（2026-12-14）：health detail 的 work 只读观测门面（L4，读 L3 日程/例程/产物/运行账；L5 health 路由相邻调用）。
additions.set('server/tomorrow/application/workHealth.js',4);
// Application gateway ports; existing rule evaluation is read via its L3 model.
additions.set('server/tomorrow/application/proactiveGateway.js',4);
additions.set('server/tomorrow/application/dynamicsGateway.js',4);
additions.set('server/tomorrow/readModels/proactiveEvaluation.js',3);
// Immutable skill catalog is pure, shared by L1 dispatch and L5 listing.
additions.set('server/tomorrow/contracts/skillsCatalog.js','shared-contract');
additions.set('server/tomorrow/application/ownerPurge.js',4);
// 2026-12-15 首屏授权：按用户同意的取整坐标查一次本地天气（L4 只读应用服务；L5 weather 路由相邻调用；不写库/不追踪）
additions.set('server/tomorrow/localWeather.js',4);
additions.set('server/tomorrow/readModels/memoryAuthorization.js',3);
additions.set('server/tomorrow/readModels/memoryCommands.js',3);
// PF-03（呈现→反馈审计 2026-12-08）：记忆候选「不对」负反馈指纹库 = L3 存储（文件锁 + 原子写，
// 与 extractStore/feedback 同层；只被 L4 应用层 extract/route 调用，不跨层）。
additions.set('server/tomorrow/extractNegative.js',3);
additions.set('server/tomorrow/application/feedBatches.js',4);
additions.set('server/tomorrow/application/briefJobs.js',4);
additions.set('server/tomorrow/evals/runner.mjs',2)
additions.set('server/tomorrow/businessDay.js','shared-contract');
additions.set('server/tomorrow/application/trace.js',4);
// 会话索引（convos.json）与 messages.json 收敛（infoflow 审计 A3，agent-163 2026-12-09）：
// 只依赖 node:fs/path 的存储适配边界，由 L5 会话路由与离线回填脚本引用；归 infrastructure（同 ownerRead
// 的鉴权/存储边界，不产生数值层号跨级边）。
additions.set('server/tomorrow/conversationsIndex.js', 'infrastructure');
// P0 G1（2026-12-10）：七个遗留 M7 路由的账号作用域边界适配器。只做 session.actor
// 判定与 owner 视图派生，和 ownerRead 同属鉴权/存储边界，归 infrastructure（不产生数值跨级边）。
additions.set('server/tomorrow/legacyAccountView.js', 'infrastructure');
additions.set('server/tomorrow/judge/classify/labelProducer.js',2);
additions.set('app/api/tomorrow/feed/batches/route.js',4);
additions.set('app/api/generate/v1/card/route.js',4);
additions.set('server/tomorrow/generate/service.js',4);
// 生成层 v2 扩展（2026-12-04 rev3）：schemaV2 是纯声明校验器，dialects 是显式方言迁移适配器；
// 两者只被 generate/service（L4）与彼此引用，无任何跨层导入，按生成层同层登记。
additions.set('server/tomorrow/generate/schemaV2.js',4);
additions.set('server/tomorrow/generate/dialects.js',4);
additions.set('app/api/generate/v1/artifacts/[hash]/route.js',3);
// Pure predicates have no layer-specific dependencies and are shared scheduling contracts.
additions.set('server/tomorrow/conditionEngine.js', 'shared-contract');
// dueTime 是零依赖纯时间计算器（dueOf 单一口径），2026-12-02 起同时被 L2 judge 与
// L4 planService/runService（due_at 生产写入）消费——同 conditionEngine 的跨层共享契约，
// 归 shared-contract 避免 L4→L1 新增跨级边（既有 judge→dueTime 边不受影响）。
additions.set('server/tomorrow/dueTime.js', 'shared-contract');
// routines（定时任务/例程）：schedule 是纯时间计算（shared-contract），store 是 L3 存储，
// service 是 L4 应用服务；未引入新增跨级边。
additions.set('server/tomorrow/routines/schedule.js', 'shared-contract');
// 主动开口队列（L3 存储）与心跳端点（L4 应用，同层声明）
additions.set('server/tomorrow/proactiveQueue.js', 3);
// 系统动力学（L3 基础设施：事件总线/回路注册；publish/register 同层编排，供 L4/L5 调用）
additions.set('server/tomorrow/dynamics/bus.js', 3);
additions.set('server/tomorrow/dynamics/loops.js', 3);
additions.set('server/tomorrow/dynamics/register.js', 3);
// publish = L4 应用编排（route(L5)→publish(L4) 相邻、publish(L4)→bus/register(L3) 相邻）
additions.set('server/tomorrow/dynamics/publish.js', 4);
// dynamics 观测端点 = L3 读入口（与 proactive/ask 同策略）
additions.set('app/api/tomorrow/dynamics/route.js', 3);
// 心跳/收件箱端点 = L3 读入口（与既有 proactive/ask 同策略，见 L131 注释）：
//   route(3)→proactiveSpeak(2)=1 相邻、route(3)→proactiveQueue(3)=0 同层、route(3)→pushGuardian(4)=1 相邻
additions.set('app/api/tomorrow/proactive/tick/route.js', 3);
additions.set('app/api/tomorrow/proactive/inbox/route.js', 3);

additions.set('server/tomorrow/routines/store.js', 3);
additions.set('server/tomorrow/routines/service.js', 4);
// 例程驱动接线（2026-12-05 第5轮）：部署入口轮询调用的薄适配器，同 briefJobs 的 L4 入口服务归层；
// driver(4)→service(4) 同层；server-3803.js 归 infrastructure，不产生跨级边。
additions.set('server/tomorrow/routines/driver.js', 4);
// 任务租约 reaper 接线（2026-12-05 第6轮 · 任务四件套收尾）：部署入口轮询调用的薄适配器，
// 同 routines/driver 的 L4 归层；taskReaper(4)→store/index(3) 相邻；server-3803.js 归 infrastructure，不产生跨级边。
additions.set('server/tomorrow/taskReaper.js', 4);
// routines 端点：走 service 编排（L4），与 service 同层声明避免跨级
additions.set('app/api/tomorrow/routines/route.js', 4);
additions.set('app/api/tomorrow/routines/[id]/route.js', 4);
additions.set('app/api/tomorrow/routines/tick/route.js', 4);
// 2026-12-03 技能（Skills）内测：lib/skills.js 只做声明+分发（L1，不 import L3/L4）；
// 执行器 engine（LLM 调用）归 L2，owner 当天摘要 ownerDigest 归 L3（读取层）。
// GET /api/tomorrow/skills 是只读清单入口：登记为 L2 读入口，避免 L5→L1 新增跨级边
// （与 proactive/ask 路由登记为 L3 读入口同一策略）。
additions.set('lib/skills.js', 1);
// 2026-12-11 基座补全 #6：lib/calc.js 确定性日期/算式计算（纯函数、零依赖，L1；被 lib/tools.js 与 chat/context 读）
additions.set('lib/calc.js', 1);
additions.set('server/tomorrow/skills/engine.js', 2);
additions.set('server/tomorrow/skills/ownerDigest.js', 3);
additions.set('server/tomorrow/skills/ownerTasks.js', 3);
additions.set('app/api/tomorrow/skills/route.js', 2);
// 2026-12-03 既有漏登记补齐：documents 可视化 HTML 渲染器属 L4（与 documents 六模块同层）。
// 该文件自 245433a 起存在但未登记，导致五层门禁报“新增运行时模块需要归层”。
additions.set('server/tomorrow/documents/htmlVisual.js', 4);
// A-K7 规则意图路由（2026-12-04）：纯判定、零依赖，同时被 L5 聊天入口链（chat/reply L2 判定引导）
// 与路由层消费——同 dueTime/conditionEngine 归 shared-contract（无新增跨级边）。
additions.set('server/tomorrow/intentRouter.js', 'shared-contract');
// 2026-12-16 架构门禁清零：纯函数跨层契约 + 研究 registry（L2/L4/L5 共用）归 shared-contract；
// material-analysis-selftest 是测试辅助，移入 __tests__ 后不再进入运行时依赖图。
additions.set('server/tomorrow/contextReminder.js', 'shared-contract');
additions.set('server/tomorrow/chat/materialAnalysis.js', 'shared-contract');
additions.set('server/tomorrow/contracts/chatResearchRegistry.js', 'shared-contract');
additions.set('server/tomorrow/revisionStore.js', 3);
// 2026-12-03 文档生成（移植自 xagent documents）+ 反问工具：
// documents 六模块属 L4 更新层（渲染产物交 L5 下载，不读 L1/L2）；askUser 归 L2 判断层（结构化反问）。
additions.set('server/tomorrow/documents/zip.js', 4);
additions.set('server/tomorrow/documents/ooxml.js', 4);
additions.set('server/tomorrow/documents/pptx.js', 4);
additions.set('server/tomorrow/documents/xlsx.js', 4);
additions.set('server/tomorrow/documents/pdf.js', 4);
additions.set('server/tomorrow/documents/service.js', 4);
additions.set('server/tomorrow/application/askUser.js', 2);
additions.set('server/tomorrow/application/videoFrames.js', 4);
additions.set('server/tomorrow/emotion.js', 2);
additions.set('server/tomorrow/memory/judgeModel.js', 2);
// 2026-12-05 记忆域三件套（热度/RRF 融合/置信度，filter-21 #14/#17/#18）：纯规则与纯计算模块
// （heat=进程内挂账注册表+排序乘数；fusion=RRF 排名融合；confidence=置信度合成+归档精华行），
// 仅依赖 node 内置或 shared-contract（contracts/memoryStrength），由 memory.js（L3）消费——
// 同 memoryDecay/conditionEngine 归 shared-contract，避免新增跨级边。
additions.set('server/tomorrow/memory/heat.js', 'shared-contract');
additions.set('server/tomorrow/memory/slots.js', 'shared-contract');
additions.set('server/tomorrow/memory/outdated.js', 'shared-contract'); // M1 事实层对账：纯函数零依赖（cc 2026-12-08）
additions.set('server/tomorrow/memory/diary.js', 'shared-contract'); // 日记纯函数：按日分组/提示词/防编校验（cc 2026-12-09）
additions.set('server/tomorrow/memory/autoCommit.js', 'shared-contract'); // 记忆直写口径：纯函数零依赖（cc 2026-12-09）
additions.set('server/tomorrow/memory/gloss.js', 'shared-contract'); // M2 原话检索注：纯函数零依赖（cc 2026-12-08）
additions.set('server/tomorrow/memory/relationExtract.js', 'shared-contract'); // B3/B4 图谱自动生长：纯函数零依赖（cc 2026-12-08）
// KG-06/07 + KG-03（2026-12-09，kg-plan §3.3/§3.4）：实体校验器与同人合并都是纯函数（只依赖 node 内置），
// 与 relationExtract 同归 shared-contract，避免 L3 存储/规则抽取之间新增跨级边；拒绝原因落盘是 L3 存储
// （文件锁 + 原子写，同 extractStore/extractNegative 同层，只被 L3 抽取调用）。
additions.set('server/tomorrow/memory/entityValidate.js', 'shared-contract');
additions.set('server/tomorrow/memory/personEntity.js', 'shared-contract');
additions.set('server/tomorrow/memory/relationRejects.js', 3);
additions.set('server/tomorrow/memory/maintenance.js', 'shared-contract'); // A2 每轮记忆维护合并：纯函数（cc 2026-12-08）
additions.set('server/tomorrow/memory/summary.js', 'shared-contract'); // M3 画像：纯函数零依赖（cc 2026-12-08）
additions.set('server/tomorrow/memory/summaryService.js', 3); // M3 画像服务：经 modelAccess 调模型（cc 2026-12-08）
additions.set('server/tomorrow/memory/diaryService.js', 3); // 日记服务：经 roleModel 调模型、profiles kind=diary 落盘（cc 2026-12-09）
additions.set('server/tomorrow/memory/searchTool.js', 3); // B3 记忆查询工具执行器（cc 2026-12-08）
// 2026-12-14 T1 语义检索补偿（无 key）：概念/同义词典+写入侧结构化规则（shared-contract 纯函数）、主题目录（shared-contract）、按主题读（L3，与 searchTool 同层）。
additions.set('server/tomorrow/memory/conceptLexicon.js', 'shared-contract');
additions.set('server/tomorrow/memory/topicCatalog.js', 'shared-contract');
additions.set('server/tomorrow/memory/topicBrowse.js', 3);
// 2026-12-14 第三轮：P0-B 冲突对账（纯函数：居住地/咖啡口味按时间线对账）→ shared-contract；P0-A 工具循环观测计数（进程内只增）→ shared-contract。
additions.set('server/tomorrow/memory/conflictReconcile.js', 'shared-contract');
additions.set('server/tomorrow/chat/loopMetrics.js', 'shared-contract');
// 2026-12-14 第四轮：P1-D 记忆↔工作写入侧链接 helper（L4 应用服务，被 chat route/workPipeline/workMemory 共用）；
// P1-F 关系人只读聚合（L4 纯读 read model）。
additions.set('server/tomorrow/application/workMemoryLinks.js', 4);
additions.set('server/tomorrow/application/relationProfile.js', 4);
// 2026-12-14 第五轮 P0-R1：显式待办句确定性建任务（L4 应用服务；被 chat route runWorkAction 调用）。
additions.set('server/tomorrow/application/chatTasks.js', 4);
// 2026-12-15 第六轮 P0-1 R3：聊天文档/可视化 → work-artifacts 登记 helper（L4，route L5 调用）。
additions.set('server/tomorrow/application/chatArtifactRegistry.js', 4);
// 2026-12-14 第七轮 P0 全来源关联：workOverview read helper（L4，route L5 调用；只读 store）。
additions.set('server/tomorrow/application/workOverview.js', 4);
// 2026-12-14 第七轮 A5 质量/简报/任务：L4 只读质量闸/同源快照辅助（route L5 调用）。
additions.set('server/tomorrow/application/briefLive.js', 4);
additions.set('server/tomorrow/insightQuality.js', 'shared-contract');
// 2026-12-14 第七轮 A4 动态灵感：L4 只读建议服务（route L5 调用）。
additions.set('server/tomorrow/application/suggestions.js', 4);
// 2026-12-14 第七轮 A2 事实分型/过滤：零依赖纯函数 shared-contract（memory/autoCommit/profile/summary/chatContext 与 A5 读口共用）。
additions.set('server/tomorrow/memory/factKind.js', 'shared-contract');
additions.set('server/tomorrow/taskQuality.js', 4);
additions.set('server/tomorrow/memory/embeddingClient.js', 2); // W1 语义检索（2026-12-14）：embedding 客户端（复用 L1 capabilities/embed；超时/校验/可注入 fake）→ L2：只依赖 L1，不新增跨级边
additions.set('server/tomorrow/memory/semanticIndex.js', 3); // W1 语义检索（2026-12-14）：embedding 索引+语义召回+预取缓存（派生文件，owner 隔离/文件锁/裁剪）→ L3：与 memory.js/searchTool 同层，被 L3 召回与 L4 chat 消费均不新增跨级边
additions.set('server/tomorrow/judge/roleModel.js', 2); // P0 角色登记表：经 modelAccess 调模型（cc 2026-12-08）
additions.set('server/tomorrow/memory/steward.js', 'shared-contract'); // P1 记忆管家纯函数（cc 2026-12-08）
// 调度内核（cc 2026-12-08，AGENT-ROLES §6.3）：作业登记表（纯数据）+ 调度器（只依赖登记表、零业务依赖）。
// 归 shared-contract：L3 记忆服务、L4 应用服务、L5 路由都经它进入后台作业，不新增任何跨级边。
additions.set('server/tomorrow/kernel/jobs.js', 'shared-contract');
additions.set('server/tomorrow/kernel/scheduler.js', 'shared-contract');
// 后台任务预算闸（task #14④，agent-143）：按业务日把 task.run 的模型用量对账进预算账，并按次数/token 上限
// 装进内核预算闸（setBudgetGate）。只读 agent-tasks 记录（L3）与预算 JSON 域（L3），经 instrumentation 启动接线；
// 归 L3（存储/读取），不新增跨级边。
additions.set('server/tomorrow/budget/agentTaskBudget.js', 3);
additions.set('server/tomorrow/application/memorySummary.js', 4);
additions.set('server/tomorrow/application/extractAutoApply.js', 4); // 自动记忆清扫：候选后台直接落库（2026-12-14）
additions.set('server/tomorrow/application/diaries.js', 4); // 日记应用层门面（cc 2026-12-09）
additions.set('server/tomorrow/application/memoryFiles.js', 4); // 文件读进记忆（cc 2026-12-09）
additions.set('server/tomorrow/application/chatFiles.js', 4); // 对话附件（cc 2026-12-10）：上传解析存副本 → 发消息带 fileId；用 L3 fileParse/fileLock
additions.set('server/tomorrow/runtime/registry.js', 3); // 底座第一期：能力注册表 + 统一入口（cc 2026-12-10）
additions.set('server/tomorrow/runtime/catalog.js', 3); // 底座第一期：现有能力登记（引用 lib/tools 与后台执行者工具定义）
additions.set('server/tomorrow/runtime/capUsage.js', 3); // 能力用量账（底座第一期）：按账号×日×能力计次/费用，L3 存储
additions.set('server/tomorrow/replyStyle.js', 3); // 反馈学习层第三步：回复风格口味（纯函数，被 L3 chat/context 读）
additions.set('server/tomorrow/evalInbox.js', 3); // 失败样本回流候选箱（L3 存储）
additions.set('server/tomorrow/noMemoryStore.js', 3); // 「这次聊天不记」服务端开关
additions.set('server/tomorrow/ownerFlags.js', 3); // 账号级小开关（打扰预算重置）
additions.set('server/tomorrow/application/memoryStale.js', 4); // 记忆时效对他可见（列出/还在/不做了）
additions.set('server/tomorrow/application/userControls.js', 4); // 他能直接改的开关门面（不记 / 打扰预算）
additions.set('server/tomorrow/interruptBudget.js', 3); // 统一打扰预算（纯函数）
additions.set('server/tomorrow/memory/freshness.js', 'shared-contract'); // 记忆时效（纯函数）
additions.set('server/tomorrow/application/exportExtras.js', 4); // 数据地图：导出补全（人格/问答/日历/例程/语音笔记/反馈/别再提）
additions.set('server/tomorrow/memory/mergeCandidates.js', 'shared-contract'); // 记忆整理第二层：挑相似对、拼提示、解析（纯函数）
additions.set('server/tomorrow/memory/recentChanges.js', 'shared-contract'); // 基座补全 #3：最近因新说法过时的记忆 →【最近变了】（纯函数）
additions.set('server/tomorrow/memory/taskLink.js', 'shared-contract'); // 记忆成熟度 #2：任务联动生命周期判定（纯函数）
additions.set('server/tomorrow/memory/topics.js', 'shared-contract'); // 记忆成熟度 #3：主题词表/归类任务/分组（纯函数）
additions.set('server/tomorrow/memory/timeContext.js', 'shared-contract'); // P0-2 时间归一（2026-12-13）：相对词/显式日期/周几/循环词的确定性日期换算与模糊拒绝（纯函数，只依赖 businessDay 共享契约）
additions.set('server/tomorrow/memory/injectionSnapshot.js', 'shared-contract'); // P0-3 注入快照审计（2026-12-13）：快照哈希/审计文本/解析（纯函数零 IO，只依赖 node:crypto）
// 2026-12-11 记忆架构补强 #1/#2：主题词表（lib 层纯数据，提示词与服务端归类共用）+ 目标判定（纯函数）。
// 两者零 IO、零业务依赖，被 L1 lib/prompts、L3 memory.js/memoryExtract 消费——归 shared-contract，不新增跨级边。
additions.set('lib/memory-themes.js', 'shared-contract');
additions.set('server/tomorrow/memory/goal.js', 'shared-contract');
additions.set('server/tomorrow/application/memoryTopics.js', 4); // 记忆成熟度 #3：记忆页主题分组 + 目标
additions.set('server/tomorrow/runtime/runLedger.js', 3); // 底座第二期：运行账（每一步记账、可追踪），L3 存储
additions.set('server/tomorrow/application/runTrace.js', 4); // 底座第二期：运行追踪读口（管理员只读）
// 底座第三期（C 线 2026-12-10）：主控拆计划 + 子任务。runtime/plan/** 是纯规则/存储（零业务依赖、只被
// application/planRuns 注入执行器）；application/planRuns 是 L4 入口编排（只被 L4 application/chat 调用，
// L4→L3 相邻；dueTime/taskOpen 为 shared-contract）——不新增任何跨级边。
additions.set('server/tomorrow/runtime/plan/detect.js', 3);
additions.set('server/tomorrow/runtime/plan/planner.js', 3);
additions.set('server/tomorrow/runtime/plan/verify.js', 3);
additions.set('server/tomorrow/runtime/plan/execute.js', 3);
additions.set('server/tomorrow/runtime/plan/receipt.js', 3);
additions.set('server/tomorrow/runtime/plan/store.js', 3);
additions.set('server/tomorrow/runtime/plan/capabilities.js', 3);
additions.set('server/tomorrow/application/planRuns.js', 4);
additions.set('server/tomorrow/application/adminMetrics.js', 4); // 内测看数（最小管理平台·B 线）：管理员只读聚合既有域，不新增存储；只被 L5 /api/admin/metrics 引用
additions.set('server/tomorrow/chat/toolDefs.js', 2); // 底座第一期：工具定义/执行器出口（相邻层转交 L1 lib/tools 与 L2 后台执行者定义）
additions.set('server/tomorrow/memory/fileReader.js', 3); // 文件读进记忆·抽取核心（cc 2026-12-09）
// 附件解析适配层（cc C1 2026-12-10）：base64/字节 → 文本（PDF=pdfjs-dist、DOCX=mammoth，均纯 JS）。
// 只被 L4 application/memoryFiles、application/chatFiles 调用，无本地依赖、无跨级边，归 L3 适配层（同 fileReader 的存储/适配边界）。
additions.set('server/tomorrow/memory/fileParse.js', 3);
// 官方文件解析（DeepSeek Files API，cc 2026-12-10）：POST /files → file_id → 对话 document 引用。
// 零本地依赖（只用 node 内置 + fetch/FormData），被 L3 fileParse 的调用方（L3 memoryExtract/fileReader、L4 application）使用，归 L3 适配层。
additions.set('server/tomorrow/memory/dsFiles.js', 3);
// OCR 适配层（DS 全家桶 2026-12-10）：字节 → 按页文字（DeepSeek POST /v1/tools/ocr）。
// 只被 L4 uploadParse 调用，纯 node 内置（fetch/FormData），无本地依赖、无跨级边，归 L3。
additions.set('server/tomorrow/memory/ocr.js', 3);
// 上传解析门面（2026-12-10）：图片→OCR、PDF/Word/文本→本地解析、扫描 PDF→OCR 兜底。
// 上承 L4 chatFiles/memoryFiles，下接 L3 fileParse/ocr——相邻层，无跨级边。
additions.set('server/tomorrow/application/uploadParse.js', 4);
additions.set('server/tomorrow/timingFeedbackStore.js', 3); // 提醒时机反馈存储（cc 2026-12-09）
additions.set('server/tomorrow/application/timingFeedback.js', 4); // 提醒时机反馈门面（cc 2026-12-09）
additions.set('server/tomorrow/timingProfile.js', 'shared-contract'); // 提醒时机口径纯函数（cc 2026-12-09）
// 后台任务（cc 2026-12-08，AGENT-ROLES §9）：存储 L3；执行循环 L3（经 L2 角色调模型与工具箱）；工具箱 L2（接 L1 联网能力、L3 只读记忆）；
// 应用服务 L4（经内核 runJob 跑执行循环，结果写回对话）。L5 聊天入口/路由只依赖 L4——无新增跨级边。
additions.set('server/tomorrow/agentTasks/store.js', 3);
additions.set('server/tomorrow/agentTasks/executor.js', 3);
additions.set('server/tomorrow/agentTasks/tools.js', 2);
// E1 第 5 项（2026-12-11）：运行工作区 = 文件系统存储边界（建/写/清/清扫，只依赖 node 内置），归 L3；
// 由 L4 应用服务建与清（同 store 一致），执行循环只接收注入的 workspace 对象（不 import，零跨级边）。
additions.set('server/tomorrow/agentTasks/workspace.js', 3);
additions.set('server/tomorrow/application/agentTasks.js', 4);
// A2 主动开口影子：判断+日志 L3（经 L2 角色），编排 L4
additions.set('server/tomorrow/readModels/proactiveShadow.js', 3);
additions.set('server/tomorrow/readModels/semanticShadow.js', 3); // 任务卡 20261217-02 P1：语义判断影子（经 L2 judge/semanticJudgement + 影子日志存储），由 L4 application/chat 接线
additions.set('server/tomorrow/chat/receiptStatus.js', 3); // 任务卡 20261217-03：执行回执 → 模型副本里的权威状态（读 L3 日程存储/投递记录），由 L3 chat/turn、chat/context 消费
additions.set('server/tomorrow/application/proactiveShadow.js', 4);
// 二总融合 M1–M4（2026-12-19，docs/erzong/SPEC-01）：分层装配与工作集是 L2 纯装配（被 L2 reply / L3 context 读）；
// 轮次快照是纯数据（被 L4 chat 与 store 事件命令共用）；到点提醒主控：判定+一次模型调用 L3，编排 L4。
additions.set('server/tomorrow/chat/promptLayers.js', 2);
additions.set('server/tomorrow/chat/workingSet.js', 2);
// S2 影子对照：纯判定对比、零依赖（被 L4 application/chat 与评测脚本读）
additions.set('server/tomorrow/chat/decisionShadow.js', 'shared-contract');
// S2 第 3 步：写入许可判断移成纯模块，回复计划与写工具越界闸共用
additions.set('server/tomorrow/chat/writeConsent.js', 'shared-contract');
additions.set('server/tomorrow/events/turnSnapshot.js', 'shared-contract');
additions.set('server/tomorrow/readModels/reminderVoice.js', 3);
additions.set('server/tomorrow/application/reminderVoice.js', 4);
additions.set('server/tomorrow/readModels/verifier.js', 3); // A4 检查员：判断+日志 L3（经 L2 角色） // M3 画像应用层门面（cc 2026-12-08）
additions.set('server/tomorrow/taskOpen.js', 'shared-contract');
// cc 2026-12-06 像人一样分轻重：任务显著度唯一口径（今天卡/对话/旧 feed 共用）+ 卡片反馈→任务处置同步（应用服务）
additions.set('server/tomorrow/taskSalience.js', 'shared-contract');
additions.set('server/tomorrow/application/cardTaskSync.js', 4);
// cc 2026-12-06 明说「记住 X」当场写入（Today memoryUpdatedFromChat）
additions.set('server/tomorrow/application/explicitMemory.js', 4);
// cc 2026-12-07 S2-② 情景记忆：别的对话里的原话按多信号检索（复用 memory.js 的中文切分与删除指纹，与 memory.js 同层），由 chat/context 消费
additions.set('server/tomorrow/memory/episodes.js', 3);
// cc 2026-12-07 相对日期注释：纯函数（只依赖 Intl），由 chat/turn、memory/episodes、application/tasks 共用
additions.set('server/tomorrow/relativeDayNote.js', 'shared-contract');
additions.set('server/tomorrow/application/agentCommitments.js', 4);
additions.set('server/tomorrow/application/nightlyInference.js', 4);
additions.set('server/tomorrow/memory/fusion.js', 'shared-contract');
additions.set('server/tomorrow/memory/confidence.js', 'shared-contract');
// U8（2026-12-11）记忆写入方权限矩阵：纯表 + 纯判定（零依赖，零 IO），被 L3 memory.js（写入闸）、
// L4 nightlyRunner（派生推断闸）、L4 判读与 L5 路由共用 → shared-contract。
additions.set('server/tomorrow/memory/writePermission.js', 'shared-contract');
// U9（2026-12-11）它替你办成的事：写一条 subject='agent' 记忆（经 store.saveAs，写入方=steward）。
// 被 L5 推送、L4 任务 worker / 产物落盘、L5 记忆页读口共用 → L4（应用服务，与 explicitMemory 同层）。
additions.set('server/tomorrow/memory/accomplishments.js', 4);
// cc 2026-12-06 M1 对话压缩：窗口外旧轮 → 前情摘要（纯函数）
additions.set('server/tomorrow/chat/digest.js', 'shared-contract');
// cc 2026-12-10 P1 自然说法自动派活：纯规则（零依赖，只被判 L2 chat/reply 调用），与 reply 同层
additions.set('server/tomorrow/chat/lookupDispatch.js', 2);
// ds-suite ② 官方联网工具轮次判定：纯规则（零依赖、零 IO），只被 L2 chat/reply 调用——与 reply 同层。
additions.set('server/tomorrow/chat/suiteIntent.js', 2);
function addFiles(layer, names) {
  for (const name of names) additions.set(floor + name + '.js', layer);
}
addFiles(3, ['readModels/reportPolicy', 'readModels/cardActions', 'collect/index', 'memory/profile']);
// P0-2 候选面扩容（agent-158，2026-12-08）：非任务候选（记忆/关系/日历/情绪）读取模型 L3，
// 只依赖 L3 存储 + 相邻 L2 判定（judge/decide/taskSalience），由 readModels/feed 与 push 观察期同层消费。
addFiles(3, ['readModels/infoCandidates']);
addFiles(2, ['judge/storeContext']);
addFiles(2, ['judge/classify/index']);
addFiles(2, ['judge/features/semantics','judge/features/snapshot','judge/features/compare','judge/features/legacyBenchmark']);
additions.set('server/tomorrow/judge/features/bypassRunner.mjs',3);
addFiles(4, ['application/cardActions', 'application/manage','application/managedBriefs']);
additions.set('server/store/managementPreferences.js',3);
additions.set('app/api/tomorrow/manage/route.js',4);
additions.set('app/api/tomorrow/manage/recover/route.js',4);
addFiles(4, ['collect/collector', 'collect/h5Sources', 'application/briefViews', 'application/feed', 'application/feedback', 'application/plans',
  'application/tasks', 'application/wakes', 'application/layoutProfile']);
addFiles(3, ['readModels/briefContext', 'readModels/feed', 'readModels/notificationHold', 'readModels/nightlyEvidence', 'readModels/pushJudge']);
// Gates model/rule/fallback and checks anchors; it never reads persisted state.
addFiles(2, ['readModels/layoutProfile']);
addFiles(5, ['presentation/brief', 'presentation/briefViews', 'presentation/feed', 'presentation/feedResponse',
  'contracts/notificationAction', 'presentation/notificationHold']);
addFiles('shared-contract', ['contracts/cardFeedback', 'contracts/feedbackAxes', 'contracts/layoutSuggestions']);
// 11b QA 卡 v2：提问结构/答案校验/可读文本是 L2 与 L4 共用的纯契约（避免 L4→L2 跨级边）。
addFiles('shared-contract', ['contracts/askCardV2']);
additions.set('lib/contracts/messageReactions.cjs', 'shared-contract');

// 2026-12-10 稳定性线：聊天入口成本闸（频控 + 每日 token 预算）是 L4 入口服务——
// 只被 L5 /api/chat 路由调用（相邻），依赖 L3 usageLedger 与 infrastructure 的 lib/rateLimit（相邻）。
additions.set('server/tomorrow/chatGate.js', 4);
// Entry services coordinate owner-scoped reads, updates and protocol decisions.
addFiles(4, ['application/calendar', 'application/chat', 'application/profile', 'application/taboos',
  'application/voice', 'application/voiceNotes']);
addFiles(3, ['chat/turn', 'chat/context', 'chat/admission', 'readModels/profile', 'readModels/taboos',
  'readModels/voiceResult', 'voiceNoteStore']);
addFiles(2, ['chat/reply', 'application/voiceDetect', 'application/gapDetect', 'application/relationCost', 'application/gapInfer', 'application/causalChain']);
addFiles(5, ['presentation/voice', 'presentation/profile', 'presentation/atlas']);
// The old voice paths now expose only compatibility exports for HTTP and note callers.
addFiles(5, ['voiceHttp']);
addFiles(4, ['voiceNotes']);

addFiles(3, ['readModels/pushInputs', 'automationDispatchJournal', 'readModels/briefInputs', 'readModels/slowLoopSignals']);
addFiles(4, ['application/memory', 'application/taskBriefs', 'application/notificationScreen']);
addFiles(5, ['presentation/dailyBriefs', 'presentation/contrastRow']);
addFiles('shared-contract', ['contracts/scenes', 'contracts/capacity', 'contracts/memoryStrength']);

// 第四批架构收敛：HTTP 入口只依赖应用服务（L4），应用服务经读取模型（L3）聚合判定（L2）
// 与基础能力（L1）。新增模块按职责归层，跨级直连由逐边清单继续只减不增。
addFiles(3, ['readModels/relations', 'readModels/taboosAdmin', 'readModels/insightCandidates',
  'readModels/extract', 'readModels/capacity', 'readModels/personSignals', 'readModels/insights',
  'readModels/signals', 'readModels/x9Ideas', 'readModels/capabilities', 'readModels/growth', 'readModels/hot']);
addFiles(4, ['application/persistence', 'application/relations', 'application/taboosAdmin',
  'application/insightCandidates', 'application/messages', 'application/extract', 'application/capacity',
  'application/fourSelf', 'application/powerPressure', 'application/insights', 'application/signals',
  'application/x9Ideas', 'application/hot', 'application/capabilities', 'application/usage',
  'application/growth', 'application/persona', 'application/preferences']);
// 2026-12-02 并行批次新增运行时模块（不属于本批写域，但按职责归层以避免“未登记模块”）。
// conversationRouter/proactiveSpeak 是纯判定（L2）；fourHashes 由 memory/events/record/discovery
// 共用的数据留痕哈希（L3，与存储/读取同层最邻接）；conversationStore 是主题会话存储（L3）；
// calendarRecording 是日历录音入口服务（L4，同 voiceNotes 的入口服务模式）。
addFiles(2, ['conversationRouter', 'proactiveSpeak']);
addFiles(3, ['fourHashes', 'conversationStore']);
addFiles(4, ['calendarRecording']);
// 2026-12-03 P0 管理平台：账号管理应用服务（L4）。
addFiles(4, ['application/admin']);

// Original map exclusions have an explicit disposition in the complete view.
// Both views are ratcheted, so moving calls to a previously omitted owner/legacy
// store cannot make an existing route-to-store dependency disappear from the gate.
const completeMap = new Map();
function supplemental(layer, ...names) { for (const name of names) completeMap.set(name, layer); }
supplemental(2, floor + 'priorityOf.js', floor + 'events/identity.js', 'lib/memory.js');
supplemental(3, floor + 'authn/ownerStore.js', floor + 'authn/store.js', floor + 'preferences.js',
  floor + 'judge/wakeStore.js', 'lib/store.js');
supplemental(4, floor + 'billing/providerDispatch.js', 'lib/scheduler.js', 'instrumentation.js');
supplemental(5, 'lib/tomorrowClient.js', 'lib/api.js', 'lib/cards.js', 'lib/cardgen.js',
  'lib/ui/onboarding-steps.js', 'lib/ui/settings-nav.js');
supplemental('shared-contract', floor + 'feedbackId.js', floor + 'tabooTerms.js');
supplemental('infrastructure', 'lib/atomicJson.js', 'lib/rateLimit.js', 'middleware.js', floor + 'restoreVerify.js',
  ...['actor.js', 'ownerRead.js', 'parseJsonObject.js', 'loopHeartbeat.js', 'loopWatch.cjs', 'providerHealth.cjs', 'runtimeMetrics.cjs', 'runBuffer.js', 'storage/tomorrowDb.js', 'storage/parity.js', 'storage/collection.js', 'memory/backend.js', 'errorEnvelope.js', 'fileLock.js', 'authn/config.js', 'loopScheduler.cjs', 'loopSchedulerState.cjs',
    'authn/mfa.js', 'authn/http.js', 'authn/index.js', 'authn/loginLimiter.js', 'authn/provision.mjs', 'dataPermissions.js'].map(name => floor + name));
// 2026-12-06 TCK 今日卡生成主流程（⑩）：应用服务 application/tckCards（L4）→ 读取模型 readModels/tckGeneration（L3）
// → 判断 judge/cardTopics + modelAccess（L2）；生成 generate/tckCard（L4，由应用服务注入选题与模型，不直连 L2）。
// 采集三源与卡包存储沿用 DSH 的 server/tck/sources、server/tck/store（external-domain，P1 归位到 collect/store 刀）。
addFiles(4, ['generate/tckCard', 'application/tckCards', 'application/tckPregen']);
addFiles(3, ['readModels/tckGeneration']);
supplemental('external-domain', 'server/tck/actions.mjs', 'server/tck/zip.mjs', 'server/tck/gate.mjs', 'server/tck/bundler.mjs',
  'server/tck/runtime/manifest.mjs', 'server/tck/runtime/index.mjs', 'server/tck/runtime/elementGuard.mjs', 'server/tck/host/host.mjs', 'server/tck/samples/followup.tck.tsx', 'lib/demo.js', 'lib/demo/share-sample.js', 'lib/fake.js');
// TCK 信息源/存储归层（2026-12-06 P2 开头提前做）：从七刀架构外（external-domain）纳入五层门禁。
// sources = L4 采集刀（对照 server/tomorrow/collect 的 collector/h5Sources/facts-ask 层号）：
//   只被 L5 生成入口消费（route(5)→sources(4) 相邻）；各源读 L3 存储相邻（conversation/task→L3、
//   memory 无内部依赖）、ask→collect/facts/ask(4) 同层——不新增任何跨级边。
additions.set('server/tck/sources/index.mjs', 4);
additions.set('server/tck/sources/conversation.mjs', 4);
additions.set('server/tck/sources/memory.mjs', 4);
additions.set('server/tck/sources/task.mjs', 4);
additions.set('server/tck/sources/ask.mjs', 4);
// ⑦ 今天卡片补信息源三源（2026-12-06）：同属采集刀 L4；各源读 L3 存储相邻（calendarStore/relationGraph 均为 L3，
//   voiceNotes 门面为 L4 同层）、契约 contract.mjs 为 L4 同层——不新增跨级边。
additions.set('server/tck/sources/calendar.mjs', 4);
additions.set('server/tck/sources/relations.mjs', 4);
additions.set('server/tck/sources/voiceNotes.mjs', 4);
// 12-10 公共日历上下文源 season：同属采集刀 L4，只依赖同层契约 contract.mjs（业务日自算）——不新增跨级边。
additions.set('server/tck/sources/season.mjs', 4);
// 信息源契约（预留，对齐 Today connectorId）：同属采集刀 L4，只依赖 node 内置。
additions.set('server/tck/sources/contract.mjs', 4);
// TCK 卡片包存储 = L3 存储层（对照 server/store 的 L3 层号）：内容寻址文件存储，
// 只依赖 fileLock/atomicJson（infrastructure），消费者 feature.mjs 仍为外部域——不新增跨级边。
additions.set('server/tck/store/index.mjs', 3);
// TCK 开关配额与生成缝（任务卡⑨）：独立外部域（路由装配的薄服务，与既有 tck 同层归层）。
supplemental('external-domain', 'server/tck/feature.mjs');
// TCK 晨间预生成（任务卡⑥）：独立外部域（例程 tick 附跑的薄编排，与既有 tck 同层归层）。
supplemental('external-domain', 'server/tck/pregenerate.mjs');
// 模型标签口胶水（任务卡十四 DSH 接入）：labelFacts 工厂（进程内缓存 + 只透四轴 + 开关默认关）
// 归 external-domain（同 feature/pregenerate）——直接桥接 L2 labelProducer（外部域桥接不计数），
// 由 L5 生成路由与预生成入口注入应用层 deps.labelFacts；应用层（tckCards/tckPregen）不新增跨级边。
supplemental('external-domain', 'server/tck/labelFacts.mjs');
// 11b QA 卡 v2（任务卡 11b 协议第八节）：askStore = L3 存储；application/asks = L4 编排；
// collect/facts/ask = L4 采集刀（answered/skipped/expired → TCK 素材）；tck/sources/ask 同层（L4）。
additions.set('server/tomorrow/askStore.js', 3);
addFiles(4, ['application/asks', 'collect/facts/ask']);

// 2026-12-02 P1 主动开口接线：proactive/ask 路由 = L2 evaluateProactive 的只读评估入口
// （authn 会话校验 + 评估读取 + 到期候选登记；无写盘、无派发、不 bump 配额）。
// 登记为 L3 读取入口：若按 app/* 缺省 L5 直连 L2 会新增 L5→L2 跨级边（逐边清单只减不增）；
// 按读取入口归层后 route(3)→proactiveSpeak(2)=1、route(3)→pushGuardian(4)=1，无新增跨级边。
additions.set('app/api/tomorrow/proactive/ask/route.js', 3);
supplemental(3, 'app/api/tomorrow/proactive/ask/route.js');
// 心跳/收件箱端点（与 proactive/ask 同策略：L3 读入口，complete 范围同步登记）
supplemental(3, 'app/api/tomorrow/proactive/tick/route.js');
supplemental(3, 'app/api/tomorrow/proactive/inbox/route.js');
supplemental(3, 'app/api/tomorrow/dynamics/route.js');

// 2026-12-03 技能清单路由：complete 视图里 app/ 默认归 L5，这里按 L2 只读入口登记，
// 否则 route(5)→lib/skills(1) 会成为新增跨级边（同 proactive/ask 的处理）。
supplemental(2, 'app/api/tomorrow/skills/route.js');

// 2026-12-10 D 线（底座第四期）：统一质检层归 L3——只 import 相邻层的纯函数做登记与汇总：
// quality/chatOutput(L3)→chat/reply(L2)=1、quality/cardOutput(L3)→generate/tckCard(L4)=1、
// quality/turn(L3)→runtime/runLedger(L3)=0、application/chat(L4)→quality/turn(L3)=1，均无新增跨级边。
additions.set('server/tomorrow/quality/checks.js', 3);      // 核对项登记表（谁守什么、命中算哪类）
additions.set('server/tomorrow/quality/chatOutput.js', 3);  // 聊天输出的逐项核对汇总（只调 reply 的纯函数）
additions.set('server/tomorrow/quality/cardOutput.js', 3);  // 卡片输出的逐项核对汇总（只调 tckCard 的纯函数）
additions.set('server/tomorrow/quality/turn.js', 3);        // 每轮 quality 摘要 + 运行账落点（开关默认关）
additions.set('server/tomorrow/quality/index.js', 3);       // 出口聚合
// F1 质检前移（2026-12-11）：quality/precheck(L3) 只调 quality 同层与 chat/reply(L2 相邻) 的纯函数；
// application/chat(L4)→quality/precheck(L3)=1 相邻；开关 TOMORROW_QUALITY_V1 默认关——不新增跨级边。
additions.set('server/tomorrow/quality/precheck.js', 3);    // 发出前 measure → 重写一次 → 再核 → 通过才发；失败回退

// G2 能力层（DSH 2026-12-11）：连接器框架 + 模型降级链。
// 连接器：声明/状态机/能力投影是纯契约（shared-contract，零依赖，被 L1 llm 之外的 L3 catalog 与 L3 service 共用）；
// 本地日历执行器（L3 适配）→ calendarStore(L3) 同层；service（L3 编排）→ store/connectors(L3) 同层、
// contract(SC) 不产生数值跨级边。模型降级：contracts/modelFallback 是 AsyncLocalStorage 纯契约（SC）；
// application/modelFallback（L4 记账口）→ runLedger/usageLedger(L3) 相邻；lib/llm(L1) → SC 不跨级；
// application/chat(L4) → application/modelFallback(L4) 同层 —— 均无新增跨级边。
additions.set('server/tomorrow/contracts/modelFallback.js', 'shared-contract');
additions.set('server/tomorrow/application/modelFallback.js', 4);
additions.set('server/tomorrow/capabilities/connector/contract.js', 'shared-contract');
additions.set('server/tomorrow/capabilities/connector/local_calendar.js', 3);
additions.set('server/tomorrow/capabilities/connector/service.js', 3);
// G4 治理（2026-12-11）：开关生命周期与按账号灰度都是纯策略（只读 env/registry 入参，零 I/O），
// 同时被 L2/L3/L4 读（chat/admission、runtime/plan/detect、application/tasks、application/agentTasks），
// 归 shared-contract 不产生任何跨级边（同 dueTime/conditionEngine 的处理）。
additions.set('server/tomorrow/contracts/flagRollout.js', 'shared-contract');   // 三态读法：off/whitelist/on
additions.set('server/tomorrow/contracts/flagGovernance.js', 'shared-contract'); // stage/owner/since/reviewBy 审计
// G3 判断与投递管道（2026-12-11，g3/judgment-delivery）：
// 13 个新文件按职责归层；开关默认关，关闭时不产生新读写、响应形状不变。
//   · 纯值契约（deliveryOutcome 九态/重要度二分/延迟记账）被 L2/L3/L4 共用 → shared-contract；
//   · pipelineFlags 只读 env 字面量（每项独立开关）→ shared-contract，避免各层各读一份；
//   · 事件契约/准入状态是 judge 层纯函数 → L2；投递账写路径/中继是应用层 → L4。
additions.set('server/tomorrow/application/chatRuns.js', 4); // E1 断线续传门面（续看 / 停止）
additions.set('server/tomorrow/runtime/runEvents.js', 'shared-contract'); // E1/⑦ 统一运行事件名表（纯数据）
additions.set('server/tomorrow/bundleLoop.js',3);
additions.set('server/tomorrow/thresholdTune.js',3);
additions.set('server/tomorrow/thresholds.js',3);
additions.set('server/store/loopArtifacts.js',3);
additions.set('server/tomorrow/pipelineFlags.js', 'shared-contract');
additions.set('server/tomorrow/contracts/pipelineStates.js', 'shared-contract');
additions.set('server/tomorrow/events/contract.js', 2);
additions.set('server/tomorrow/admissionState.js', 2);
additions.set('server/tomorrow/deliveryOutcome.js', 4);
additions.set('server/tomorrow/deliveryRelay.js', 4);
additions.set('server/tomorrow/application/deliveryRecording.js', 4);
// store/deliveryJournal(L3)、store/sourceRuns(L3) 与 judge/importanceDeferral(L2) 按目录自动归层。

// 2026-12-11「提示词集中管理」：server/tomorrow/prompts/* 只存模型提示词文本与纯拼装函数（零依赖，
// 被 L2/L3/L4 共同读取），按 shared-contract 归层；不产生任何数值层跨级边。
for (const file of ['index', 'persona', 'portrait', 'maintenance', 'cards', 'files', 'guards']) {
  additions.set('server/tomorrow/prompts/' + file + '.js', 'shared-contract');
}
// 2026-12-12 P0 任务系统（项目/父子/优先级/标签/依赖/看板）：
// contracts/taskBoard 是纯规范化+环检测（零依赖，被 L3/L4/L5 与前端口径共用）→ shared-contract；
// projects/*Store 直接落 SQLite（server/store 同层）→ L3；application/* 编排校验 → L4；
// 三个新增 HTTP 端点由下方统一规则强制 L5，不继承域层。
additions.set('server/tomorrow/contracts/taskBoard.js', 'shared-contract');
additions.set('server/tomorrow/projects/projectStore.js', 3);
additions.set('server/tomorrow/projects/taskGraphStore.js', 3);
additions.set('server/tomorrow/application/projects.js', 4);
additions.set('server/tomorrow/application/taskBoard.js', 4);
// 2026-12-12 记忆链路（阶段 0/A 方案）：侧聊写入语义闸——纯函数零 IO，被 L4 application/admission 调用 → shared-contract。
additions.set('server/tomorrow/memory/sideSemanticGate.js', 'shared-contract');
// 2026-12-12 D1 文档实体化：entityMigration 只编排迁移（读 artifact + 写 056 三表）→ L4 application；
// entityStore 直接落 SQLite（server/store 同层）→ L3；entityContract 纯契约 → shared-contract；entityService 编排 → L4。
additions.set('server/tomorrow/documents/entityMigration.js', 4);
additions.set('server/tomorrow/documents/entityStore.js', 3);
additions.set('server/tomorrow/documents/entityContract.js', 'shared-contract');
additions.set('server/tomorrow/documents/entityService.js', 4);
additions.set('app/api/tomorrow/projects/route.js', 5);
additions.set('app/api/tomorrow/projects/[projectId]/route.js', 5);
additions.set('app/api/tomorrow/tasks/board/route.js', 5);
// 2026-12-12 P0 日程/日历（feature/p0-calendar-20261212）：calendar/ 域按职责归层。
//   · rrule（RRULE 子集解析/展开）、reminders（提醒触发时刻）、eventContract（实体归一/冲突判定）都是纯函数零 IO，
//     被 L3 存储、L4 应用与前端口径共用 → shared-contract（同 dueTime/conditionEngine 的处理）；
//   · eventStore 直接落 SQLite（server/store 同层）→ L3；application/scheduleEvents 只编排校验 → L4；
//   · 三个新增 HTTP 端点由下方统一规则强制 L5，不继承域层。
additions.set('server/tomorrow/calendar/rrule.js', 'shared-contract');
additions.set('server/tomorrow/calendar/reminders.js', 'shared-contract');
  additions.set('server/tomorrow/calendar/eventContract.js', 'shared-contract');
  additions.set('server/tomorrow/calendar/eventStore.js', 3);
  additions.set('server/tomorrow/calendar/timeContract.js', 'shared-contract');
  additions.set('server/tomorrow/execution/operationLedger.js', 3);
  additions.set('server/tomorrow/execution/calendarKernel.js', 4);
  additions.set('server/tomorrow/application/scheduleEvents.js', 4);
additions.set('server/tomorrow/application/injectionAudit.js', 4); // P1-5 注入审计读口门面（2026-12-13）：L5 health 经此读 L3 事件，只读只查本人
additions.set('server/tomorrow/memory/tuning.js', 'shared-contract'); // 动态调配底座（2026-12-13）：注入阈值运行时配置（纯函数零 IO，只被 L2 inject 读）
additions.set('server/tomorrow/memory/memoryTools.js', 2); // 批次 C 模型写工具（2026-12-13）：update/forget 逐字 quote + 版本 CAS，复用 L2 记忆 store
additions.set('app/api/tomorrow/events/route.js', 5);
additions.set('app/api/tomorrow/events/[eventId]/route.js', 5);
additions.set('app/api/tomorrow/events/range/route.js', 5);
// P1 习惯/目标（2026-12-12，feature/p1-habits-goals）：纯计算（业务日/streak/90 天热力图/目标进度）零依赖零 IO，
// 被 L4 服务与（未来）读模型共用 → shared-contract；SQLite 三表存储 L3（migration 052）；应用服务 L4；
// HTTP 入口 L5 只依赖 L4 —— route(5)→service(4)=1、service(4)→store(3)=1，无新增跨级边。
additions.set('server/tomorrow/habits/calc.js', 'shared-contract');
additions.set('server/tomorrow/habits/progress.js', 'shared-contract');
additions.set('server/tomorrow/habits/store.js', 3);
additions.set('server/tomorrow/habits/service.js', 4);
additions.set('app/api/tomorrow/habits/route.js', 5);
additions.set('app/api/tomorrow/habits/[id]/route.js', 5);
additions.set('app/api/tomorrow/habits/[id]/checkin/route.js', 5);
additions.set('app/api/tomorrow/goals/route.js', 5);
additions.set('app/api/tomorrow/goals/[id]/route.js', 5);
// P1 复盘/统计（2026-12-12，feature/p1-review-stats）：把一周/一月的既有事实折成四个数并写复盘。
//   · period/stats/report = 周期运算、四指标+热力图+趋势、报告正文与模型输入拼装：零依赖零 IO → shared-contract；
//   · read（读模型）/store（报告快照 SQLite，migration 055）/reportService（经 L2 roleModel 调模型 + 规则兜底）→ L3；
//   · service（应用编排/开关/信封）→ L4；HTTP 入口 L5 只依赖 L4 —— route(5)→service(4)=1、
//     service(4)→read/store/reportService(3)=1、reportService(3)→roleModel(2)=1，无新增跨级边；
//   · 前端 public/review-card.js 属页面脚本（historical 归 L5，零 import，无跨级边）。
additions.set('server/tomorrow/review/period.js', 'shared-contract');
additions.set('server/tomorrow/review/stats.js', 'shared-contract');
additions.set('server/tomorrow/review/report.js', 'shared-contract');
additions.set('server/tomorrow/review/read.js', 3);
additions.set('server/tomorrow/review/store.js', 3);
additions.set('server/tomorrow/review/reportService.js', 3);
additions.set('server/tomorrow/review/service.js', 4);
additions.set('app/api/tomorrow/stats/weekly/route.js', 5);
additions.set('app/api/tomorrow/stats/monthly/route.js', 5);
additions.set('app/api/tomorrow/review/route.js', 5);
additions.set('public/review-card.js', 5);
// 2026-12-14 W3 记忆锚点/判断留痕/记忆质量：L4 只读聚合（memoryAnchors/memoryQuality/judgments）+ L3 可选留痕存储（judgmentLog）。
// 依赖方向：route(L5)→application(L4)→memory/store/runLedger/workArtifactStore/verifier(L3)，均为相邻层；不新增跨级边。
additions.set('server/tomorrow/application/memoryAnchors.js',4);
additions.set('server/tomorrow/application/memoryQuality.js',4);
additions.set('server/tomorrow/application/judgments.js',4);
additions.set('server/tomorrow/judgmentLog.js',3);
// 2026-12-15 B1（经典版 UI manifest + 4 个只读 View）：L4 只读应用服务（uiManifest/uiViews）+ L5 HTTP 适配器。
// 依赖方向：route(L5)→application(L4)→既有 briefLive/scheduleEvents/routines/tasks/memoryTopics/memory/memoryFiles/
// voiceNotes/workDelivery（同 L4）与 L3 存储/shared-contract/infrastructure；不新增跨级边；旧 /capabilities 与旧读口不动。
additions.set('server/tomorrow/application/uiManifest.js', 4);
additions.set('server/tomorrow/application/uiViews.js', 4);
additions.set('app/api/tomorrow/ui-manifest/route.js', 5);
additions.set('app/api/tomorrow/views/today/route.js', 5);
additions.set('app/api/tomorrow/views/tasks/route.js', 5);
additions.set('app/api/tomorrow/views/memory/route.js', 5);
additions.set('app/api/tomorrow/views/inbox/route.js', 5);
// 2026-12-15 B3A 管理台配置中心（内测管理台 MVP）：可热改参数元数据 = 纯声明/纯校验（shared-contract）；
// 运行时覆盖存储 = L3（文件锁 + 原子写，仅 allowlist 键落盘/应用）；配置中心应用服务 = L4（合并 env-registry
// 与 runtime-switches、敏感值掩码、CAS/审计/回滚）；HTTP 入口 = L5（只依赖 L4 与 authn 边界）。
// 依赖方向：route(L5)→application/adminConfig(L4)、adminConfig(L4)→runtimeOverrides/authn.store(L3) 均相邻；
// instrumentation.js(L4) 启动时调 runtimeOverrides(L3) 捕获基线并应用持久化覆盖，不新增跨级边。
additions.set('server/tomorrow/contracts/adminTunables.js', 'shared-contract');
additions.set('server/tomorrow/runtimeOverrides.js', 3);
additions.set('server/tomorrow/application/adminConfig.js', 4);
additions.set('app/api/admin/config/route.js', 5);
// 2026-12-17 对话门控（任务卡 20261217-01）：ResponsePlan 本轮回应计划 = 纯函数契约（shared-contract）；
// 只读 intentRouter（shared-contract）与 memory/autoCommit（shared-contract）的判定信号，被 chat/reply(L2)
// 与 chat/admission(L3) 消费；不落盘、不调模型、不新增跨级边。
additions.set('server/tomorrow/responsePlan.js', 'shared-contract');
// Phase2A read-only Turn Engine: state read model L3; tool allowlist and native tool-call loop L4 (same-layer loop->tools; injected deps, no writes).
additions.set('server/tomorrow/readModels/turnState.js', 3);
additions.set('server/tomorrow/turnEngine/taskState.js', 4);
additions.set('server/tomorrow/turnEngine/tools.js', 4);
additions.set('server/tomorrow/turnEngine/loop.js', 4);
// Phase2B-1: shadow readonly wrapper (loop only), same L4 layer. claimGuard was withdrawn from release.
additions.set('server/tomorrow/turnEngine/shadow.js', 4);
// HTTP adapters cannot inherit a domain layer, even from a historical exception.
for(const registry of [additions,completeMap])for(const file of registry.keys())if(file.startsWith('app/api/')&&file.endsWith('/route.js'))registry.set(file,5);
export const reviewedAdditions = () => new Map(additions);
export function classify(file, complete = false) {
  if(file.startsWith('app/api/')&&file.endsWith('/route.js'))return 5;
  if(['server.js','server-3803.js'].includes(file)||file.startsWith('scripts/voice-bridge/'))return 'infrastructure';
  if (complete && completeMap.has(file)) return completeMap.get(file);
  if (complete && file.endsWith('.css')) return 'asset';
  if (complete && file.startsWith('app/')) return 5;
  if (additions.has(file)) return additions.get(file);
  const original = historicalLayerOf(file);
  if (original > 0) return original;
  if (original < 0) return 'external-domain';
  if (completeMap.has(file) || !inHistoricalScope(file)) return 'original-exclusion';
  return 'unclassified';
}

function* publicScripts(directory, relative = 'public') {
  for (const entry of readdirSync(path.join(directory, relative), { withFileTypes: true })) {
    const file = path.posix.join(relative, entry.name);
    if (entry.isDirectory()) yield* publicScripts(directory, file);
    else if (entry.isFile() && /\.(?:[cm]?[jt]s|[jt]sx)$/.test(file) && !/\.(?:test|spec|d)\.[^.]+$/.test(file)) yield file;
  }
}

export function inspectEdges(graph) {
  const result = { originalScope: [], complete: [], unclassified: [], contractImports: [] };
  for (const [from, imports] of graph) {
    if (classify(from, true) === 'unclassified') result.unclassified.push(from);
    for (const to of imports) {
      if (classify(from, true) === 'shared-contract' && classify(to, true) !== 'shared-contract') {
        result.contractImports.push(from + ' -> ' + to);
      }
      for (const profile of ['originalScope', 'complete']) {
        if (profile === 'originalScope' && !inHistoricalScope(from)) continue;
        const a = classify(from, profile === 'complete'), b = classify(to, profile === 'complete');
        if (typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) >= 2) {
          result[profile].push('L' + a + '->L' + b + ' ' + from + ' -> ' + to);
        }
      }
    }
  }
  for (const list of Object.values(result)) list.sort();
  return result;
}

export function scan(directory = root) {
  const graph = importEdges(directory);
  const extras = [...publicScripts(directory), ...['middleware.js', 'instrumentation.js'].filter(f => existsSync(path.join(directory, f)))];
  const files = new Set([...graph.keys(), ...extras]);
  for (const file of extras) {
    const program = parseProgram(file, readFileSync(path.join(directory, file), 'utf8'));
    graph.set(file, new Set([...dependencies(program)].map(spec => localTarget(file, spec, files)).filter(Boolean)));
  }
  return inspectEdges(graph);
}

export function baselineLines(result) {
  return ['originalScope', 'complete'].flatMap(profile => result[profile].map(edge => profile + ' ' + edge));
}

export function compareBaseline(known, actual) {
  const current = new Set(actual), approved = new Set(known);
  return { added: actual.filter(edge => !approved.has(edge)), removed: known.filter(edge => !current.has(edge)) };
}

// A batch can name the baseline it was assigned. The final check still covers both graphs.
export function targetOptions(args) {
  if (!args.length) return { limit: target, scope: 'both' };
  const [limit, flag, scope] = args;
  if (!/^\d+$/.test(limit) || !Number.isSafeInteger(Number(limit))) return null;
  if (args.length === 1) return { limit: Number(limit), scope: 'both' };
  if (args.length === 3 && flag === '--scope' && ['originalScope', 'complete'].includes(scope)) {
    return { limit: Number(limit), scope };
  }
  return null;
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const mode = process.argv[2];
  const args = process.argv.slice(3);
  const gate = targetOptions(args);
  if (!['--list', '--target'].includes(mode) || !gate || (mode === '--list' && args.length)) {
    console.error('Usage: node server/tomorrow/archtest/fiveLayers.mjs --list | --target [limit [--scope originalScope|complete]]');
    process.exitCode = 2;
  } else {
    const result = scan();
    if (mode === '--list') console.log(baselineLines(result).join('\n'));
    else {
      const profiles = gate.scope === 'both' ? ['originalScope', 'complete'] : [gate.scope];
      // 默认双图门禁：原范围 ≤ target（写死 40）；完整运行时 ≤ completeTarget（只减不增）。
      // 显式 --scope 时仍按传入上限核验单图。
      const caps = {};
      for (const profile of profiles) caps[profile] = gate.scope === 'both' && profile === 'complete' ? completeTarget : gate.limit;
      console.log('原范围补图 ' + result.originalScope.length + '；完整运行时 ' + result.complete.length +
        '；核验 ' + profiles.map(profile => profile + ' ≤ ' + caps[profile]).join(' + '));
      if (profiles.some(profile => result[profile].length > caps[profile])) process.exitCode = 1;
      const known = readFileSync(new URL('./legacy-cross-edges.txt', import.meta.url), 'utf8')
        .split(/\r?\n/).map(line => line.trim()).filter(line => line && !line.startsWith('#'));
      const added = compareBaseline(known, baselineLines(result)).added;
      for (const edge of added) {
        const [, from, , to] = edge.split(' ').slice(1);
        const lines = readFileSync(path.join(root, from), 'utf8').split(/\r?\n/);
        const line = lines.findIndex(text => text.includes(to.replace(/\.js$/, '')) || text.includes(path.posix.basename(to, '.js')));
        console.error('新增跨级边 ' + edge + ' @ ' + from + ':' + (line + 1));
      }
      if (added.length) process.exitCode = 1;
    }
    if (result.unclassified.length || result.contractImports.length) {
      console.error('尚待归层或契约依赖复核', result.unclassified, result.contractImports);
      process.exitCode = 1;
    }
  }
}
