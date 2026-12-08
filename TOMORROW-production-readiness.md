# Tomorrow 多账户与多实例生产骨架审计

任务 5，静态只读核对主仓 C:/Users/Administrator/Desktop/Today-H5-Prototype @ fd301e0。下列路径和行号均相对该提交。SQLite 表名用数据库前缀区分。任务 1 的 d722aea 提交单列为增量。未访问生产数据或凭据，未修改产品代码。

当前是**单会话演示架构**。在配置多账户之前，需要同时改身份绑定、任务与 Run 的数据隔离，以及以任务为输入的派生和推送路径。多实例上线还需要共用数据库与跨进程幂等协调。本次没有两账户或跨机运行结果。

- app/api/tomorrow/session/route.js:7–15 由演示开关控制，签发固定 actor。server/tomorrow/actor.js:3–13 只接受该 actor。server/p5/auth.js:11–49 提供签名和过期检查，middleware.js:32–41 的共享操作密钥也不具备个人身份。
- server/store/sqlite.js:281–285,309–334,384–419 的任务创建、查找、修改、列表和认领无租户条件。app/api/tomorrow/tasks/route.js:8–13、app/api/tomorrow/tasks/[taskId]/route.js:31–55 依赖此门禁。server/tomorrow/pushGuardian.js:96–146 分 actor 选偏好与订阅，但仍读取全局任务列表。Feed、简报、容量、布局、模式、照见与风险读取同类数据。
- app/api/tomorrow/runs/route.js:8–13 列表未按 actor 过滤。app/api/chat/route.js:129–145,239–248 在基线读写旧全局聊天缓存。任务 1 后仍需验证上下文、SSE、工具与旧 /api/state 接口各自采用的数据源。

## JSON 域逐项核对

「有」表示相关存储方法具有 actor 条件，仍须通过跨账号与并发验证。「部分」表示分区条件未贯穿所有方法、上限或派生消费。

| 文件及域 | actor 分区 | 基线证据与待改 |
|---|---|---|
| .data/store.json 或 LEGACY_STORE_DIR/store.json | 无 | lib/store.js:6–7,14–53 单文件与进程内缓存，包含消息、任务、记忆、卡片、偏好、用量。app/api/state/route.js:16–27 直接读取。生产个人数据退出该通道，有明确归属的旧数据再迁。 |
| app.db.json StorePort 回退 | 部分 | server/store/json.js:9–27 读失败回空、整文件改写，基础对象多无 owner。168–192 显式偏好有 owner，Run 有 actor 且列表不筛。生产不自动降级到另一份独立数据。 |
| tomorrow-state.json，反馈、任务处置、三维质量 | 部分 | server/tomorrow/feedback.js:63–68,241–263,266–291,304–347,363–435 actor 查询、撤销、更新与质量计数。fresh 快照或缺 actor 的读可返回全量，反馈 ID 全文件去重。 |
| memory.json | 有 | server/tomorrow/memory.js:10–12,16–32 按 actor 读写、真删、版本确认。app/api/tomorrow/insights/route.js:16–32 有旁路文件读取，迁移时收回数据访问层。 |
| calendar.json | 部分 | server/tomorrow/calendarStore.js:78–116 读单条、写入、删除按 actor，列表缺 actor 时返回全量。 |
| convos.json，对话标题与元数据 | 有 | app/api/tomorrow/conversations/route.js:20–23,66–106,112–145 以 actor + id 存取。标题归属与消息归属应一起验。 |
| extract-pending.json | 部分 | server/tomorrow/extractStore.js:9–24,28–74 通过 actor 过滤与去重；队列 100 条上限全局，读失败回空，读改写无跨进程锁。 |
| delivery-states.json | 有 | server/tomorrow/deliveryStates.js:161,229–268，以 actor + taskId 存取，生产须额外核实任务自身 owner。 |
| capacity-log.json | 有，业务写入待核 | server/tomorrow/capacityInfer.js:130,205–228，只留该 actor 的记录并按 actor 查询。容量路由注明只读，任务输入仍全局（app/api/tomorrow/capacity/route.js:13,39）。 |
| engagement-quota.json | 无多账户并存 | server/tomorrow/engagementQuota.js:94,105–141，整份一个 actor 及其主题计数，新 actor 重建 entries。 |
| person-profile.json，观察、自述与图谱 | 无多账户并存 | server/tomorrow/personProfile.js:64,128–170，整文件只有一个 actor，新 actor 覆盖。`server/tomorrow/personAtlas.js:7` 复用该域。 |
| scene-state.json | 无多账户并存 | server/tomorrow/sceneContext.js:33,97–115，整文件一个 actor/scene，新写替换。 |
| suppression-rules.json | 有 | server/tomorrow/suppression.js:141,217–259，actor 限定列表、单条、更新、撤回。 |
| relations.json | 有 | server/tomorrow/relationGraph.js:74,96–160，actor 限定写入、去重、分层与读取。 |
| ask-log.json | 部分 | server/tomorrow/proactiveAsk.js:65–67,110–125，追加记录带 actor，内部读全局且 ID 以全局长度生成。 |
| push-subscriptions.json | 部分 | server/tomorrow/pushService.js:21,213–278，actor + endpoint 关联，发送去重键带 actor。server/tomorrow/pushGuardian.js:118,151–158 的任务选择和按 endpoint 回写需改为可授权的 actor 任务与签名通知回执。 |
| judge-wake.json | 有 | server/tomorrow/judge/wakeStore.js:9,45–69，按 actor + taskId + 日键，另需确认 taskId 归属。 |
| persona.json | 有 | server/tomorrow/persona.js:29,74–82,113–147，按 actor 一条记录，多个 actor 并存。 |
| x9.json，动态、点子、资源 | 有 | server/tomorrow/x9Store.js:29,53–90,137–225，actors[actor] 显式分区，读写和删除局限该分区。 |
| messages.json（任务 1，d722aea） | 有，actor + conversationId | 该提交的 server/tomorrow/messageStore.js:17–19,124–165 按 actor + 会话划分序号、存取和幂等，仍用共享 JSON 文件与本机锁。app/api/tomorrow/messages/route.js:12–18 从门禁取 actor；app/api/chat/route.js:134–155,285 接入该作用域。上线前验证会话元数据归属、跨实例分页与同时提交，及旧聊天退役。 |
| server/fixtures/*.json 与评估／合成样本 | 不适用 | app/api/messages/route.js:9、server/p5/api.js:27,42 等直接读取静态样本。生产用户接口与样本路由分开。 |

## SQLite 域逐项核对

迁移文件在 server/data/migrations，下表简称 sqlite.js 指 server/store/sqlite.js。主 StorePort 见 server/store/index.js:1–9，使用本机 SQLite WAL（sqlite.js:8–11,18–44,118–137），JSON 备援另有数据文件。表定义带 actor 只说明数据形状。预留表与当前运行的 JSON 同名域分别记录。

| 表 | actor 分区 | 基线证据与待改 |
|---|---|---|
| app.schema_migrations | 不适用 | 001_init.sql:2–5、sqlite.js:31–44，库级元数据，投产由单迁移进程串行执行。 |
| app.batches | 无 | 001_init.sql:6–10、sqlite.js:153–166,444–455，全局旧卡片批次。 |
| app.widgets | 无 | 001_init.sql:11–15、sqlite.js:156–165,449–454，挂在全局批次下。 |
| app.briefs | 无 | 001_init.sql:16–21、sqlite.js:168–190，旧简报配置全局。新简报 app/api/tomorrow/briefs/route.js:16–24 另由业务数据生成，任务仍需加 actor。 |
| app.brief_preferences | 无 | 001_init.sql:22–25、sqlite.js:192–207，只按简报 ID，和个人显式偏好分离。 |
| app.feedbacks | 无 | 001_init.sql:26–29、sqlite.js:300–307，旧 widget 反馈全局。 |
| app.feature_flags | 不适用 | 001_init.sql:30–32、sqlite.js:439–440，全局功能开关。 |
| app.ws_tickets | 部分 | 001_init.sql:33–36、sqlite.js:463–473、app/api/ws/ws-ticket/route.js:6。虽有 user_id，当前源于样本；生产语音票据独立绑定登录会话、受众和到期。 |
| app.events | 无 | 001_init.sql:37–41，旧投影域，与 tomorrow_events 分开。 |
| app.tasks | 无 | 002_tasks_diaries_memories.sql:3–15、032_tasks_event_id.sql:4–5、sqlite.js:309–419。加不可空 owner 和复合键，所有子域沿该 owner 限定。 |
| app.diaries | 无 | 002_tasks_diaries_memories.sql:16–22、sqlite.js:423–428，全局旧日记。 |
| app.memories | 无 | 002_tasks_diaries_memories.sql:23–34、003_memories_unique.sql:3、sqlite.js:431–437，旧表全局去重、读取；和正式 memory.json 不同。 |
| app.object_feedbacks | 无 | 005_object_feedbacks.sql:1–12、sqlite.js:210–237，按对象和 ID 读写。 |
| app.receipts | 无，任务子域 | 008_receipts.sql:1–12、sqlite.js:400–408，按 taskId；生产经任务 owner 加外键和作用域。 |
| app.preferences | 部分 | 009_preferences.sql:1–8、sqlite.js:240–263，列表部分写入按 owner，按 ID 读与全局覆盖仍需隔离。app/api/tomorrow/settings/route.js:90–97 须随改。 |
| app.runs | 部分 | 010_runs.sql:1–14、sqlite.js:266–297、有 actor 列，但存在全局 operationId 和列表。app/api/tomorrow/runs/route.js:8–13 与详情/SSE 的 actor 检查口径不一。 |
| app.task_attempts | 无，任务子域 | 013_task_attempts.sql:3–14、sqlite.js:352–375，仅 taskId/attempt。 |
| app.task_events | 无，任务子域 | 013_task_attempts.sql:17–26、sqlite.js:364–381，仅 attemptId。 |
| app.scene_state | 预留，actor 主键 | 014_scene_state.sql:4–9，实际 scene-state.json 为单槽。 |
| app.delivery_states | 预留，actor + taskId | 016_delivery_states.sql:5–14、server/tomorrow/deliveryStates.js:19–20，实际 JSON。 |
| app.suppression_rules | 预留，带 actor | 017_suppression_rules.sql:5–18、server/tomorrow/suppression.js:139–141，实际 JSON。 |
| app.engagement_quota | 预留，带 actor | 018_engagement_quota.sql:4–14，实际 JSON 单槽。 |
| app.proactive_queue | 带 actor，接线 UNKNOWN | 019_proactive_queue.sql:4–14。消费启用前验任务归属、幂等和失败回执。 |
| app.relations | 预留，带 actor | 020_relations.sql:4–15、server/tomorrow/relationGraph.js:74，实际 JSON。 |
| app.profile_state | 预留，actor 主键 | 021_profile.sql:5–11，当前画像 JSON 单槽。 |
| app.ask_log | 预留，带 actor | 022_ask_log.sql:3–13、server/tomorrow/proactiveAsk.js:65–67，运行台账为 JSON。 |
| app.capacity_log | 预留，带 actor | 023_capacity_log.sql:5–16、app/api/tomorrow/capacity/route.js:13，JSON 域并存。 |
| app.growth_events | 有 | 024_growth.sql:2–9、app/api/tomorrow/growth/route.js:17–32、app/api/tomorrow/insight-board/route.js:81–86，读写带 actor。毕业场景还连全局任务。 |
| app.insight_board | 有 | 025_insight_board.sql:2–14、app/api/tomorrow/insight-board/route.js:46–47,72–93，列表、修改和读回带 actor。 |
| app.person_atlas | 预留，actor 主键 | 026_person_atlas.sql:5–12、server/tomorrow/personAtlas.js:7，实际复用画像 JSON。 |
| app.four_self | actor 主键，持久化 UNKNOWN | 027_four_self.sql:4–10。真实 Gateway 输入与缓存须验 actor 来源。 |
| app.timing_log | 预留，带 actor | 028_timing_log.sql:3–13，运行写入 UNKNOWN。 |
| app.pattern_l2 | 预留，带 actor | 029_patterns.sql:6–19、server/tomorrow/patternL2.js:11。app/api/tomorrow/patterns/route.js:31 运行样本来自全局任务。 |
| app.risk_l3 | 预留，带 actor | 029_patterns.sql:21–32、server/tomorrow/riskL3.js:19。app/api/tomorrow/risk-watch/route.js:40–41 仍取全局任务。 |
| app.graduation_snapshot | 预留，带 actor | 030_graduation.sql:5–14、server/tomorrow/graduation.js:15。app/api/tomorrow/graduation/route.js:21–40 的任务输入仍全局。 |
| app.tomorrow_events | 部分 | 031_tomorrow_events.sql:5–23；server/tomorrow/events/record.js:46–61,87、discovery/eventReader.js:19 查询和落库带 actor，部分计数/更新只按 eventId（events/counts.js:18,45）。 |
| app.tomorrow_projections | 部分，继承父事件 | 031_tomorrow_events.sql:26–34、server/tomorrow/events/record.js:61,87–103，仅存 eventId 与目标。反查和级联须校验父事件及目标 owner。 |
| app.tomorrow_day_state | 有 | 033_global_state.sql:5–13、server/tomorrow/events/state.js:25,39–40，actor/day/field 复合键。 |
| app.insight_candidates | 有 | 034_insight_candidates.sql:4–15、server/tomorrow/discovery/candidateStore.js:27,42,55，actor 条件落实。兑现到记忆时仍需校验关系对象。 |
| p5.proposals | 无 | server/p5/persist.js:4–11 的独立库。server/p5/store.js:8,30,41 按 ID，没有 owner。生产隔离该实验入口。 |
| p5.traces | 无 | server/p5/store.js:9,31,42，决策关联无 owner。 |
| p5.feedbacks | 无 | server/p5/store.js:10,21–22,57–58，全局 ID。 |
| p5.policies | 全局配置 | server/p5/store.js:11,62–63，平台规则版本可保持全局，个人规则派生另分。 |
| p5.queue | 部分 | server/p5/store.js:12，有授权者而无 tenant claim。 |
| p5.approvals | 部分 | server/p5/store.js:13，actor 是审批人，proposal 全局唯一，未保证租户隔离。 |
| p5.operations | 无 | server/p5/store.js:15，全局幂等键，应改 actor + operationId。 |
| p5.updates | 无 | server/p5/store.js:16，按 correlation/dedupe key，不隔离个人更新。 |

## 认证方案对照

| 方案 | 实施 | 取舍 |
|---|---|---|
| 托管身份服务 + OIDC（建议首批） | 身份服务处理注册、登录、账号恢复与 MFA。应用使用授权码 + PKCE，校验签名、issuer、audience、nonce，把 issuer + sub 映射成不可变内部用户 ID，提供可撤销会话。 | 减少自行维护凭据与恢复。团队仍负责对象权限、账号迁出、供应商 SLA。 [OpenID Connect Core](https://openid.net/specs/openid-connect-core-1_0.html) · [RFC 9700](https://www.rfc-editor.org/rfc/rfc9700) |
| Auth.js + 上游身份提供方 + 共享数据库会话 | 在应用内处理 OAuth/OIDC 集成和回调，由数据库会话统一撤销。生产 actor 只能从服务端会话产生。 | 账号和会话生命周期可控，团队须维护适配器、回调、轮换和撤销。 [Auth.js 会话策略](https://authjs.dev/concepts/session-strategies) · [Next.js 认证指南](https://nextjs.org/docs/app/guides/authentication) |
| 自管账号与凭据 | 使用成熟认证实现与密码散列技术，自行运营注册、验证、找回、MFA、风控和凭据泄露响应。 | 仅在确有账号主权或私有部署需求时考虑。维护与异常响应成本最高。 [Next.js 认证指南](https://nextjs.org/docs/app/guides/authentication) |

共用约束：服务端生成或读取可信 actor，数据访问层逐对象校验，采用 Secure / HttpOnly 同站会话 Cookie 与写入 CSRF 防护。浏览器、请求体或语音推断不提供授权。限定语音代理的 Origin，升级后在建立供应商连接前核会话或一次性票据。推送和调度使用独立、可撤销的内部服务身份。

## 发布路径和验收步骤

1. **确认启动工件。** fd301e0 的 next.config.mjs:5–11 将产品入口指向 /tomorrow.html。Dockerfile:6–16 和 package.json:6–8 使用完整依赖、构建后 `next start`。主仓未跟踪 D 盘运行实例的 `node server.js` 路径。后者负责 Next、WS 代理及内部定时器。Next standalone 工件自带精简 server，默认不会追踪自定义 server，二者选择独立启动路径。 [Next.js 自定义服务器](https://nextjs.org/docs/app/guides/custom-server) · [Next.js 构建输出](https://nextjs.org/docs/app/api-reference/config/next-config-js/output)
2. **拆开语音桥和调度。** 建议 TLS 反代分发普通 HTTP/SSE 至 Next、语音升级至单独的 voice bridge，独立进程运行定时任务。代理关闭 SSE 缓冲，验证断开传播和桥侧心跳。旧 instrumentation.js:2–6 的调度避免随每台实例启动。app/api/tomorrow/push/tick/route.js:10–21 当前只在已配置 token 时核验，生产拒绝未配置的调用，内网执行且限权限。app/api/tomorrow/guardian/status/route.js:8–16 当前无真实心跳，对外监控以 worker 心跳为准。 [Next.js 自托管指南](https://nextjs.org/docs/app/guides/self-hosting)
3. **上线账户之前补租户键。** 先备份并在隔离库核对旧数据归属。未知记录隔离保留。为各域加不可空 owner、外键和 owner + id/operationId 唯一约束，修复全局读取与单槽 JSON。服务、后台 job、模型上下文和推送都必须先按同一可信 actor 过滤。保留 denied、退订撤回、显式真删和推断文案规则。单机验证用单独 STORE_DATA_DIR、LEGACY_STORE_DIR、P5_STORE_PATH。
4. **多机改共享持久化与协调。** SQLite WAL 依赖同主机共享内存，并发写者受限，网络文件系统不能充当多机共享 WAL。建议迁共享关系数据库（例如 PostgreSQL），共享限流与租约服务。进程内滑窗（server/tomorrow/ownerRead.js:5–18）及本机 JSON 原子写不提供跨机一致性。worker 用持久租约、栅栏令牌、幂等回执，推送用持久通知出箱与发送去重，数据库迁移单独串行运行。 [SQLite WAL](https://www.sqlite.org/wal.html)
5. **构建、上线和回滚。** 固定锁文件及 Node 版本，生产镜像排除工作区运行数据和凭据。选择 standalone 时发布生成服务器并复制 public、.next/static，加上 server/store/sqlite.js:10–11,31–51 动态读取的迁移和所需静态工件。验证旧演示签发、样本接口和共享调度在生产域关闭，确认冷启动、SW 版本、TLS、备份恢复和回滚。 [Next.js 构建输出](https://nextjs.org/docs/app/api-reference/config/next-config-js/output)
6. **监控与证据。** app/api/health/route.js:18–49,54–68 当前只检查本地库。生产拆 liveness、readiness（共享库和版本）、worker 与 bridge 心跳。记录 request/turn/run/job、结果及错误码，避开正文、音频、令牌与订阅地址。监控错误率、SSE 完成与取消、写入异常、积压、推送回执和桥健康，用户界面不加入评分或新指标。
7. **验收门槛。** 用 A/B 两个合成账号覆盖列表、单对象、历史/SSE、关联引用、反馈撤回/真删、推送和任务处置。两实例同时提交、认领、发送和取消，断开单节点后查回执和恢复；验证无串户与重复副作用。部署验证拆成账号隔离、运行韧性、真实设备三个结果。

新增测试 0。供应商、运行平台、旧数据归属、真实设备、跨机并发和生产运行结果均为待定或 UNKNOWN。DSH 后续对齐前端、调度和演示，生产身份、数据迁移与部署留后续批次。全量功能回归以同批主仓记录为准。
