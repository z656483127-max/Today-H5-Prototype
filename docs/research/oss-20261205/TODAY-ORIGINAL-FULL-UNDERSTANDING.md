# Today 原版全盘理解：架构系统 · 全链路机制 · 功能说明

> 材料：`_交付包.rar`（481 文件/16.7MB：20 份 L0-L7 规格+22 数据文件+38 TCK 卡片包+207 业务源码）
> + `_原版机制取证.rar`（17 份取证台账）+ `00_Today原版机制15问全对照.html`（533KB）
> 分析方式：4+4+1 agent 逐字逐句 + 程序全量扫描（数据/枚举/API/卡片/源码）

## 一、架构系统（七层，L0-L7）

```
L0 证据底座     128 路由权威定论（81 页 + 47 API）、30 条 opal 路由
L1 客户端外壳   Electron 进程模型 + 34 WebBridge 契约 + 79 IPC
L2 原生宿主     PlatformHost：45 本地工具 schema（27 已细化/2 完整/20 缺）
L3 前端应用层   87 页面 + 1,740 条文案（24 域）
L4 TCK 卡片层   6-7 文件包格式 + SHA-384 寻址 + Shadow DOM
L5 接口层       推送判断管道（7 源 → router → 9 态）
L6 云端执行层   microsandbox（6 组件+6 wrapper 白名单）+ 11 办公 CLI
L7 数据层       9 个 IndexedDB 库 + 7 张表 + 8 个版本迁移
```

**双平面架构（最关键的真相）**：
```
消息平面：五 part 消息结构（无 tool-call）+ 伪流式快照
设备平面：WS Invocation（设备侧工具调用）
→ /v1/messages 只吃单 content → 记忆/历史/人格全在服务端拼
→ 双层认证：Cookie → 3600s JWT（提前 60s 续）
→ OS Agent 云本双轨；三层资产：连接器(98/55) → 技能(aexSkillHash) → 卡片(37)
```

## 二、全链路机制（判断管道为核心）

### 判断管道（7 源 → router → 9 态）

```
7 源：connector · news · open · life_options · deep_work · explorer · legacy_outreach
（pipelineVersion v5）

每源 sourceRuns：taskId/traceId/iterations/toolCalls/candidatesFound/outcomeSummary
  ↓
candidates：fact（≤32768 字）+ evidences（≤100 条：statement+source+ref+url+occurredAt）+ freshUntil
  ↓
router：route = fast / queue / refuse + reasonCode + confidence（0-1）
  ↓
importance：classificationInputs → important / notImportant → selected / pendingImportant
  ↓
act → relay（plannedRelay 中继）
  ↓
9 态 actOutcome：push · noDelivery · deferredDnd · suppressed · pending ·
                quarantined · canceled · notRun · unknown
（三中间态：时间不对=deferredDnd / 不应发=suppressed / 不能发=quarantined）
通知策略：notifyPolicy 仅 always | if_action
三策略：含 aged_fairness（破低分死循环）
判断的是「信息」不是「人」；7 源 → identityKey 去重
```

### 记忆机制（15 问权威答案）

```
记忆不在上下文——Markdown 外存，约凌晨 3 点夜间批量重建（build_up_memory 独立任务）
每轮 full/lean 注入可降级；超限标 truncated
存储无限（cursor 分页）；注入有限
双向记忆 + 凌晨 3 点反思（官方口径）
亲密度/时机评价/六类数据源
```

### 分类机制

```
枚举权威：TASK_DOMAINS 11 类、morning/evening_brief、两动作名
242 枚举（实际用到不到 20 组）
意图分类 = 判断管道上游（classificationInputs）
```

### 卡片机制（TCK）

```
6 文件包（发布剥离 build.json 后）：format.json · integrity.json · manifest.json ·
  widget.css · widget.mjs · widget.properties.css（+ 构建期 build.json）
format 严格 tckbFormat=2
寻址：widget.mjs 的 SHA-384 → base64url → /api/widgets/v1/[hash]/bundle.tckb（内容即地址）
Shadow DOM：widget.css 首行 :host；@property 重注册 Tailwind 变量；tck-coarse/tck-pointer 双指针
```

### 数据层

```
9 IndexedDB 库：canonical-chat / chat-v2 / chat-v2-composer / chat-composer-attachments /
  today-query-cache / today-feeds-query-cache-v2 / today-agent-profile / today-artifacts / ...
7 张表 + 8 个版本迁移
```

## 三、功能说明（官方口径）

### 产品定义

```
六个连接、双向记忆、主动推荐（官方三主张）
≥2 连接器 + 通知权限三硬约束
三档套餐：$20/$200（全球）；国内永久免费+3亿 tokens
2 亿美元融资 8 家（含蚂蚁）；零用户数字披露
可靠性官方零数字；主动性自评"二三十分"
不提供独立邮箱/号码/钱包（与 Muse Poppy 相反）
macOS 权限最深
安全是确认式非防护式
```

### 实测边界值（硬数据）

```
上下文 950KB≈237k 收下 / 1000KB≈250k 报 400（官方 200k；单条 1MiB；截断头 60%+尾 40%）
附件 20MB；回复 30 分钟；空闲断流 90 秒；WS 8 秒
轮询 700ms/50 条；progress=已用 vs progressText=剩余；倍率 1/4/5/8/16×
不注册握手→4003；错 optionId→403；设备 ID web_<uuid>
APK 实测（1.26.1）：打通 Cookie→JWT/设备注册/工具注册/WS(/ws?framesEnabled=false&ticket=)/
  心跳 30s/online=true——唯一未通：设备不在云端 agent 可见列表（"有通道，差最后握手"）
```

### 功能完整性（诚实账）

```
39 项对照：20 项缺失
81 页覆盖：35 页
27 工具：仅 2 个完整覆盖、缺 20
242 枚举：不到 20 组用到
三缺口：打电话（8 态枚举）/ Skills / 模板目录
102 项：17 已实现（16.7%）/ 63 未做；M 域实时全模态 6 项 100% 缺失
```

## 四、数量口径（权威数据文件，程序全量扫描）

```
all_classes.tsv        2,813 行（2,812 className）
all_components.tsv     1,055 行（1,054 组件）
all_enums.tsv          243 行（242 枚举）
all_i18n_keys.tsv      1,776 行（1,775 keys；en/ja/zh 三语言 JSON）
all_data_attrs.tsv     645（data-testid 1,452 次）
api_full.tsv           142（141 API：74 GET/44 POST/9 PUT/9 DELETE/5 PATCH；129 唯一路径）
api_paths.csv          635 行（归一化路径）
chunk_graph.tsv        988（代码块图）
28 数据文件合计 → 1,054 组件/2,812 className/1,775 i18n/11,410 JSX 节点
128 路由/141 契约/72 工具/9 IDB 库/242 枚举（V2 权威口径）
```

## 五、我们 vs 原版的机制偏差（关键，对照我们实现）

```
②判断：原版是【7 源→router→9 态】的投递管道（判断"信息该不该投递"）
      → 我们 judge4 是【keep/reform/defer/drop】4 verdict（判断"任务保留/改造"）
      ⚠️ 语义级差异：原版判断的是"信息/投递"，我们判断的是"任务/产物"——
      9 态里的 deferredDnd/suppressed/quarantined 我们对应的是 defer/drop，
      但"时间不对/不应发/不能发"三分的语义我们丢了
③分类：原版 242 枚举（实际<20 组）+ TASK_DOMAINS 11 类
      → 我们 intentRouter 意图路由 + 四轴分类（9.6%）——枚举级对齐、多轴缺失
④卡片：原版 TCK 6 文件包+SHA-384+Shadow DOM
      → 我们 schemaV2 五层 JSON（载体不同：JSON 卡 vs tckb 代码包）
⑤存储：原版 9 IndexedDB+7 表+8 迁移（客户端）；服务端 WebDAV
      → 我们 SQLite 双轨+memory.json（自创——H5 无客户端 IDB，服务端替代）
记忆：原版 Markdown 外存+凌晨 3 点夜间重建+full/lean 注入
      → 我们 memory.json 候选→确认两段+nightlyRuns——机制同构、链路不同
采集：原版 7 源（connector/news/open/life_options/deep_work/explorer/legacy_outreach）
      → 我们 14 源注册+journal（自建）
```

## 六、矛盾的权威说法（作者自标，需注意）

```
10 处源内矛盾 + 7 处跨文件矛盾 + 22 项算术核对（15 过/7 不过）
最需先修：
  ① 12 的 PUT vs POST 工具注册（阻塞级自相矛盾）
  ② 05 Table 8 计数 5,104>4,674 且占比合计 109.21%
  ③ 08 三处计数错（55≠50、10≠17、22≠29）
  ④ 05 称 Venus 为自家论文 vs 06 明确否定
  ⑤ 5 条未闭合（108/128 路由、171/200+ 健康指标、runtime.exe 239/253/282MB、老二报告日期、91% 自评）
```

## 七、一句话全盘理解

```
Today 的真身 = 双平面（消息平面 + 设备平面）的桌面 Agent：
  前端 87 页 + TCK 卡片（SHA-384 内容寻址 + Shadow DOM）+
  判断管道（7 源→router→9 态投递）+
  云端 microsandbox 执行 + 9 IDB 库数据层 +
  Electron 外壳（34 WebBridge/79 IPC/45 本地工具）
它的核心不是"聊天"，是"信息投递判断"（7 源×9 态）+ "卡片执行呈现"（TCK 代码包）。
我们的 H5 复刻 = 机制同构（判断/记忆/卡片/管理都照了）、载体自创（JSON 卡 vs TCK 包、
SQLite vs IDB、H5 vs Electron）、判断语义有偏差（4 verdict vs 9 态）。
```

## 八、报告索引（本轮全部产出）

```
C:/todaycap/orig-00.md          导航与施工图（读法/抄写矩阵/21章13步）
C:/todaycap/orig-L5.md          判断层 9 态（7 源/router/9 态逐字）
C:/todaycap/orig-L4L7.md        TCK 卡片 + 数据层（7 文件/SHA-384/9 IDB）
C:/todaycap/orig-13.md          15 问全对照 + 取证（记忆/判断/A3/缺口）
C:/todaycap/spec-L0L1L2.md      L0 证据底座（81页/47API）+ L1 + L2（45 工具）
C:/todaycap/spec-L3-L6.md       L3（87页/1740文案）+ L6（microsandbox/11 CLI）
C:/todaycap/spec-L5bcd.md       L5b/c/d 契约（2,657 对象/141 API/Schema 绑定结论）
C:/todaycap/spec-复盘.md        复盘三件套（JSX 三版/覆盖度/矛盾清单）
C:/todaycap/forensic-rest.md    取证 12 份（功能审计/APK/边界值/7 专题/架构线索）
```
