# 手机内测稳定性验收记录

基线 master f845d1ce。1f724f7b 的历史 CI 49770289122 已通过。生产状态由 Windows operator 独立记录，仓库验证不代表已部署。

## S-01 模型

在 Node instrumentation 注册被动观察器。主模型逻辑请求结束时更新 provider-health.json。鉴权、余额、权限、超时、频控、其他故障均标记降级，用户取消、模拟回答、降级模型成功不清除主模型故障。首次失败、原因变化、连续第三次失败写入 loop-alerts.json。仅记录分类、次数与时间，不采集提示、回复、供应商错误体或凭据。402 是余额不足信号，不能推算余额。没有主动扣费探测。

- 服务存活用 GET /api/health，provider 仅报最近状态。GET /api/health?ready=model 没有成功观测或上次失败时返回 503。不得将模型探针接到服务自动重启。带登录会话读取 detail=1 查看 provider.at、reason、failures 与 alerts。记录跨重启保留，时间过旧时需用测试账号验证新请求。
- 隔离验证用 node --test lib/llm-circuit-retry.test.mjs server/tomorrow/p1-health-initializing.test.mjs。供应商替身只监听回环地址。验收 402 一次派发、落盘脱敏、恢复、未观测时拒绝就绪。
- Windows operator 从当前主仓执行 D:\todaycap\sync-muse2.ps1 -CheckOnly，确认无未处理 override，核对新备份并保留回滚版本，再按既有 -Full 流程发布。先验证存活，再用内测账号完成一轮真实对话，记录就绪状态及时间。不要用故障密钥在生产注入 402。
- 遇 402 先核对供应商额度与授权。只由 operator 在本地密钥管理器选择已授权备用凭据，按既有 canonical restart-3803 流程重新加载，验证后再撤销旧凭据。只保留指纹与审批记录。确认服务身份可读、管理员可维护后才移除仓库环境文件多余 ACL。清点旧 worktree、计划任务引用与离线副本，确认无依赖后再清理。不得把凭据、环境文件或 webhook URL 写入 PR。
- 若发布失败，恢复已验证版本和对应配置，保留故障记录。未授权自动切换或循环重试。外部投递、真实凭据与 Windows ACL 需要本地验证。

## 用户确认

明确指令可直接执行并核对真实写入和回执，含糊指令保留草案。明确授权的普通事实可直存并回执，其余需确认。U9 计划使用真实汇总，外部连接器按用户指示暂缓，优先手机端服务。

## S-03 与 S-08 守护和长跑

- 先在隔离机以测试目录核验，Windows operator 用现有服务身份运行。以下仅为部署后本地命令，GitHub 不执行生产变更。

```powershell
powershell.exe -NoProfile -File .\scripts\ops\stability-watch.ps1 -DataDir C:\todaycap\view-data -BackupDir C:\todaycap\backups
node scripts/ops/soak-report.mjs C:\todaycap\view-data 24
```

- 把第一条作为独立监控任务每分钟运行一次，禁止重叠。不替换已有 StabilityWatch 的服务恢复逻辑。退出 0 正常，1 有检查不通过，2 采集失败。禁止仅凭退出码重启服务。DB 用只读 quick_check，部署前先评估耗时。WAL 512MiB、磁盘 2GiB、备份与 Nightly 30h 是本次初始阈值。备份检查仅覆盖大小、名称和时间，不能替代解压及恢复演练。Nightly 的 LastTaskResult 以本地任务为准。
- 保留原 canonical restart-3803.ps1 和 restart-voice.ps1 流程。隔离演练需把实例端口指向隔离服务，禁止直接停生产。监控脚本默认读本机 3803，不会自行杀进程、改域名或更换密钥。生产 operator 另行验收语音桥、公网域名和原任务自动恢复。
- 由 operator 在任务和服务各自的受控环境配置 LOOP_ALERT_WEBHOOK。首次失败与持续 60 次失败告警，429/5xx 延时重试一次，网络超时保留失败记录，禁止追随重定向。管理员在管理页内测看数区点“查看运行告警”后认领，确认不等于恢复。重复认领以首次为准。外部投递及确认需要内测管理员实际演练。
- 数据目录 api-日期.jsonl 按活跃分钟记录 RSS、API 次数、5xx、耗时至少 3 秒的请求数和最长耗时，不写请求路径与内容。下一分钟首个请求刷新上一分钟，强杀可能丢最后一分钟。stability-日期.jsonl 记录 DB、WAL、模型最近观测、磁盘、备份、Nightly 和服务状态。均按 UTC 文件名。先按本地保留策略纳入轮转，保护文件权限。
- 24h 观察用第二条，任一来源缺失或间隔超过 3 分钟、存在失败检查或 5xx 都返回非零。对照起止/峰值 RSS 和慢请求复核趋势，用户反馈与公网测量单独归档。单元测试覆盖短窗口拒绝、故障落盘、重复抑制和告警重试。尚无生产长跑结果。

### S-02 手机端操作验收
- 已确认的口径为明确提醒直接执行，核验本轮事件回执及新增记录，多项草案确认前不得写入。任务编辑与列表按北京时间展示。明确授权的普通事实可直接保存，其他待确认事实单条核对，后台不得代确认。
- 隔离实例 Chromium iPhone 13 模拟，五条直接提醒均有对应新增日程，P5、P7 通过，P8 用规则抽取样例验证。不能代替真实模型 Nightly。operator 需使用独立干净测试账号运行原版 keypath 与 everyday，归档脱敏计数和失败步骤，目标 11/11、20/20。不得在生产账号造数据。

### S-04/05/06/07/09 手机端与发布门禁

主任务和记忆保留经典版现有交互，冻结旧装配的功能扩展，新增列表功能只接 views/tasks、views/memory。主列表允许修缺陷和安全问题。任务比较相同可见 ID、标题与截止时间，分组排除 muted，摘要不截断。记忆比较新写入事实的 ID 和文本，排除 taboo、内部测试、系统结果与助手成就。单条修改仍走领域写接口，成功时使在途旧读无法回填缓存。不要把侧边聚合的条数直接等同于分页长度。

- 聊天内 GET、信息流批次、通知、灵感、反思、记忆来源、v4 和集成卡片用 TomorrowAPI.getResult 或兼容 get。前者返回 ok/status/data 及 Retry-After、ETag、请求标识、类型、修改时间等允许的响应头。非 JSON 失败保留 HTTP 状态，超时为 status=0，普通错误不缓存。明确停用仍保留服务端码。独立卡片预览、QA/TCK 自有协议、语音二进制、SSE、导出原文和下载、服务工作线程、登录与管理页仍有独立传输。清单 classic-fetch-sites.json 按原始调用摘要冻结，新增业务代码禁止直接 fetch。变更必须人工复核用途再更新，禁止 CI 自动重写。
- 演示实例经页面 Server-Timing 提示启动，不包含身份信息，不授权任何访问。部署代理应保留此头。真实账号仍由服务端验证。health-mock 仅供模拟，P10 保留原验证。authenticated-muse 不重新挂载，manage 仅管理使用，连接器继续演示标注，外部账号接入按用户要求暂缓。
- 干净隔离 checkout 先 npm ci、npm run build:classic、npm run build，再执行 npm run perf:frontend、node scripts/ops/classic-request-guard.mjs、npx playwright install chromium、node scripts/ops/mobile-gate.mjs。禁止在部署目录执行浏览器夹具。CI 生成临时会话与推送材料，不访问真实模型。浏览器要求无重复、无权限错误和 5xx、首屏脚本 ≤900 KiB、CLS ≤0.022、320px 输入可达，覆盖任务/记忆/今日及健康模拟页。网络错误契约单独注入，不替代真实数据回读。
- CI 执行 node scripts/ops/deploy-guard-selftest.mjs --repo-wrapper 检查仓库模板。Windows operator 先对照 scripts/ops/sync-muse2.ps1 与本机入口，执行无参数 selftest，D3/D4 必须实际通过。核对 DB 与备份新鲜度、override 与发布 SHA，失败停止部署。按现有 sync-demo 预部署备份和 canonical restart 路径，验证本地、公网、voice、真实登录与 Nightly。回滚使用上个已验 SHA 重新构建，保留鉴权和 override 校验，数据恢复须先隔离演练。留存脱敏时间、备份标识、前后 SHA、结果和失败原因。

### S-08 / S-10 只读活动和诊断
- 手机记忆页「关于我」只列本账号最近 200 个任务中终态与同一次执行成功回执匹配的条目，以及最近 50 个已登记文件。按时间倒序，任务 ID 与文件摘要分别去重，不经 raw facts。没有设备送达回执时不声称提醒已送达。数据源出错必须展示可重试失败。此前 R71 对 raw facts 的隔离断言不变。
- 手机设备按 UTC 日覆盖写入本地计数，仅日、错误、请求、慢请求四项，不上传。控制台 TM.telemetry.daily() 查看，TM.telemetry.clearDaily() 清除。计数覆盖本机同源 API 资源计时及 TM 记录到的错误，不用于识别个人。
- 运行目录增加 provider-日期.jsonl，每次模型观测仅时间和原因枚举。API 活跃分钟增加进程实例标识及 429 次数。operator 要把这两类数据和守护日志一起轮转，至少保留观察窗口。新版本启动满 24 小时后执行 soak-report，任一重启、429、模型错误、5xx 或观测中断均需核查，模型观测为零时失败率为 null，不能据此判定模型健康。升级前旧格式不可当作完整长跑报告。
